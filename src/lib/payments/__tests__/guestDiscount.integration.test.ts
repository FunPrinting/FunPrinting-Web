import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// --- mocks --------------------------------------------------------------------
const rz = vi.hoisted(() => ({
  links: new Map<string, any>(),
  created: [] as any[],
  refunds: [] as any[],
  released: [] as string[],
  seq: 0,
}));
vi.mock('@/lib/payments/razorpayApi', () => ({
  createPaymentLink: vi.fn(async (input: any) => {
    const id = `plink_${++rz.seq}`;
    const link = { id, short_url: `https://rzp.io/i/${id}`, status: 'created', amount: input.amount, amount_paid: 0, reference_id: input.referenceId, payments: null };
    rz.links.set(id, link);
    rz.created.push(input);
    return link;
  }),
  fetchPaymentLink: vi.fn(async (id: string) => rz.links.get(id)),
  cancelPaymentLink: vi.fn(async (id: string) => ({ ...rz.links.get(id), status: 'cancelled' })),
  refundPayment: vi.fn(async (paymentId: string, amount: number, opts: any) => {
    const r = { id: `rfnd_${++rz.seq}`, amount, status: 'pending', paymentId, opts };
    rz.refunds.push(r);
    return r;
  }),
  fetchPaymentTransfers: vi.fn(async () => [{ id: 'trf_1', recipient: 'acc_ABCDEFGHIJKLMN', amount: 0 }]),
  releaseTransfer: vi.fn(async (id: string) => { rz.released.push(id); return { id }; }),
}));
const side = vi.hoisted(() => ({ dispatched: [] as string[], invoices: [] as string[], adminNotices: 0, invoiceFails: 0 }));
vi.mock('@/lib/wssClient', () => ({
  notifyPartnerJobs: vi.fn(async (_p: string, reason: string) => { if (reason === 'new') side.dispatched.push('new'); return { ok: true, delivered: 1 }; }),
}));
vi.mock('@/lib/jobs/emails', () => ({ sendShopDelayEmail: vi.fn(async () => true), sendRefundEmail: vi.fn(async () => true) }));
vi.mock('@/lib/invoiceEmail', () => ({
  sendInvoiceEmail: vi.fn(async (o: any) => {
    if (side.invoiceFails > 0) { side.invoiceFails -= 1; return false; }
    side.invoices.push(o.orderId);
    return true;
  }),
}));
vi.mock('@/lib/notificationService', () => ({ sendPaymentNotification: vi.fn(async () => { side.adminNotices += 1; return true; }) }));
const afterQueue = vi.hoisted(() => [] as Array<() => unknown>);
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (fn: () => unknown) => afterQueue.push(fn) }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/ratelimit', () => ({
  checkRateLimit: vi.fn(async () => null),
  getClientIdentifier: () => '203.0.113.9',
  orderCreationRateLimit: {},
  statusRateLimit: {},
}));

import { getServerSession } from 'next-auth';
import { createPrintCheckout } from '@/lib/payments/checkout';
import { createTemplateCheckout } from '@/lib/payments/templateCheckout';
import { runFulfilment } from '@/lib/payments/fulfil';
import { syncPaymentFromRazorpay, markLinkClosed } from '@/lib/payments/reconcile';
import { startRefund } from '@/lib/payments/refunds';
import { signUploadReceipt } from '@/lib/uploads/receipt';
import { hashGuestToken } from '@/lib/guest/token';
import { POST as checkoutRoute } from '@/app/api/checkout/route';
import { GET as quoteRoute } from '@/app/api/checkout/quote/route';
import { GET as orderRoute } from '@/app/api/orders/[id]/route';
import { GET as paymentRoute } from '@/app/api/payments/[ref]/route';
import { POST as claimRoute } from '@/app/api/orders/claim/route';
import { POST as webhook } from '@/app/api/payments/webhook/route';
import { signForTests } from '@/lib/payments/signatures';
import Payment from '@/models/Payment';
import Order from '@/models/Order';
import Partner from '@/models/Partner';
import Pricing from '@/models/Pricing';
import User from '@/models/User';
import DynamicTemplate from '@/models/DynamicTemplate';

const WEBHOOK_SECRET = 'whsec_test';
const GUEST_ID = 'guestbrowser0123456789';
let mongo: MongoMemoryServer;
let shopId = '';
let buyer: { id: string; email: string; role: string; name: string };

function receipt(pages = 10, uid = buyer.email) {
  return signUploadReceipt({ url: `https://res.cloudinary.com/demo/${pages}.pdf`, name: `doc${pages}.pdf`, mime: 'application/pdf', size: 1000, pages, estimated: false, uid });
}
function files(uid = buyer.email, pages = 10) {
  return [{ receipt: receipt(pages, uid), pageSize: 'A4', color: 'bw', sided: 'single', copies: 1 }];
}
function signedInput(over: Record<string, unknown> = {}) {
  return {
    idempotencyKey: `key-${Math.random().toString(36).slice(2)}`,
    customerInfo: { name: 'Buyer', phone: '9876543210', email: buyer.email },
    files: files(),
    delivery: { type: 'pickup', partnerId: shopId },
    paymentMethod: 'online',
    ...over,
  } as any;
}
function guestBody(over: Record<string, unknown> = {}) {
  return {
    idempotencyKey: `key-${Math.random().toString(36).slice(2)}`,
    guest: { name: 'Asha Guest', phone: '+91 98765 43210', email: 'asha@example.com' },
    files: files(`guest:${GUEST_ID}`),
    delivery: { type: 'pickup', partnerId: shopId },
    ...over,
  };
}
function post(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost${url}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
}
function get(url: string, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost${url}`, { headers });
}
const signedIn = (u: { id: string; email: string } | null) =>
  vi.mocked(getServerSession).mockResolvedValue(u ? ({ user: { id: u.id, email: u.email, role: 'customer', name: 'Buyer' } } as any) : null);
async function linkOf(referenceId: string) {
  return (await Payment.findOne({ referenceId }).lean<any>()).razorpay.paymentLinkId as string;
}
function payLink(linkId: string) {
  const link = rz.links.get(linkId);
  link.status = 'paid';
  link.amount_paid = link.amount;
  link.payments = [{ payment_id: `pay_${linkId}`, amount: link.amount, status: 'captured', method: 'upi' }];
  return `pay_${linkId}`;
}
async function payAndSettle(referenceId: string) {
  const paymentId = payLink(await linkOf(referenceId));
  await syncPaymentFromRazorpay(referenceId, 'reconcile');
  return paymentId;
}
function webhookRequest(body: object) {
  const raw = JSON.stringify(body);
  return new NextRequest('http://localhost/api/payments/webhook', {
    method: 'POST',
    body: raw,
    headers: { 'x-razorpay-signature': signForTests(WEBHOOK_SECRET, raw), 'x-razorpay-event-id': `evt_${Math.random()}`, 'content-type': 'application/json' },
  });
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('guestdiscount');
  process.env.NEXTAUTH_SECRET = 'x'.repeat(32);
  process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_test';
  process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
  await Promise.all([Payment.init(), Order.init(), User.init()]);
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  rz.links.clear();
  rz.created.length = 0;
  rz.refunds.length = 0;
  afterQueue.length = 0;
  delete process.env.RAZORPAY_ROUTE_ENABLED;
  signedIn(null);
  // ₹5 per B&W page: 10 pages = ₹50
  const shop = await Partner.create({
    userId: 'shop-owner',
    businessName: 'Default Shop',
    isActive: true,
    razorpayAccountId: 'acc_ABCDEFGHIJKLMN',
    pricing: { printing: { a4: { blackAndWhite: { singleSided: 5, doubleSided: 8 }, color: { singleSided: 10, doubleSided: 15 } } }, binding: { spiral: 30, perfect: 50, staple: 10 } },
    location: { type: 'Point', coordinates: [77, 28] },
  });
  shopId = String(shop._id);
  await Pricing.create({
    basePrices: { A4: 5, A3: 10 },
    multipliers: { color: 2, doubleSided: 1.5 },
    deliveryCharges: { pickup: 0, delivery: { '0-5': 10, '5-10': 20, '10-15': 30, '15-20': 40, '20+': 50 } },
    additionalServices: { binding: 20, resumeTemplate: 0, minServiceFee: 5, minServiceFeePageLimit: 1 },
    updatedBy: 'test',
  }).catch(() => undefined);
  const u = await User.create({ name: 'Buyer', email: 'buyer@example.com', provider: 'email', emailVerified: true, phone: '9876543210' });
  buyer = { id: String(u._id), email: 'buyer@example.com', role: 'customer', name: 'Buyer' };
});

describe('guest checkout', () => {
  it('creates an order and payment with guest fields and only the token hash', async () => {
    const res = await checkoutRoute(post('/api/checkout', guestBody(), { cookie: `fp_guest=${GUEST_ID}` }));
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.amounts).toEqual({ subtotal: 5000, fee: 150, total: 5150 }); // guests pay full price
    expect(data.discount).toBeUndefined();
    expect(data.guestToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(data.guestOrderUrl).toBe(`/orders/${data.orderId}?t=${data.guestToken}`);
    const p = await Payment.findOne({ referenceId: data.referenceId }).lean<any>();
    expect(p).toMatchObject({ guest: true, guestContact: { name: 'Asha Guest', phone: '9876543210', email: 'asha@example.com' }, guestTokenHash: hashGuestToken(data.guestToken) });
    expect(p.userId).toBeUndefined();
    const o = await Order.findOne({ orderId: data.orderId }).lean<any>();
    expect(o).toMatchObject({ guest: true, contactEmail: 'asha@example.com', customerInfo: { name: 'Asha Guest', phone: '9876543210' }, guestAccess: { tokenHash: hashGuestToken(data.guestToken), pickupCode: expect.stringMatching(/^\d{4}$/) } });
    expect(o.userId).toBeUndefined();
    expect(o.customerInfo.email).toMatch(/@guest\.funprinting\.invalid$/);
    // The raw token is stored nowhere
    expect(JSON.stringify([p, o])).not.toContain(data.guestToken);
    // Razorpay customer = the guest
    expect(rz.created[0].customer).toEqual({ name: 'Asha Guest', contact: '9876543210', email: 'asha@example.com' });
  });
  it('validates the guest and needs the guest upload cookie', async () => {
    const bad = await checkoutRoute(post('/api/checkout', guestBody({ guest: { name: 'A', phone: '12345' } }), { cookie: `fp_guest=${GUEST_ID}` }));
    expect(bad.status).toBe(400);
    const noCookie = await checkoutRoute(post('/api/checkout', guestBody()));
    expect(noCookie.status).toBe(400);
    const otherBrowser = await checkoutRoute(post('/api/checkout', guestBody(), { cookie: 'fp_guest=someoneelse0123456789' }));
    expect(otherBrowser.status).toBe(400);
    expect((await otherBrowser.json()).error).toMatch(/another user/);
  });
  it('Cash on Pickup needs sign-in (401)', async () => {
    const res = await checkoutRoute(post('/api/checkout', guestBody({ paymentMethod: 'cod' }), { cookie: `fp_guest=${GUEST_ID}` }));
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe('sign_in_required');
    await expect(
      createPrintCheckout({ id: '', email: 'g@guest.funprinting.invalid', role: 'guest' }, { ...signedInput(), paymentMethod: 'cod' }, 'http://x', { guest: { name: 'Asha', phone: '9876543210' } })
    ).rejects.toMatchObject({ status: 401 });
    expect(await Order.countDocuments()).toBe(0);
  });
  it('the token opens the order and its payment; a wrong token is 404; the hash never leaves the server', async () => {
    const data = await (await checkoutRoute(post('/api/checkout', guestBody(), { cookie: `fp_guest=${GUEST_ID}` }))).json();
    const ok = await orderRoute(get(`/api/orders/${data.orderId}`, { 'x-guest-token': data.guestToken }), { params: Promise.resolve({ id: data.orderId }) });
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.guestView).toBe(true);
    expect(body.order.guestAccess.pickupCode).toMatch(/^\d{4}$/);
    expect(body.order.guestAccess.tokenHash).toBeUndefined();
    expect(body.order.guestAccess.tokenSealed).toBeUndefined();
    const viaQuery = await orderRoute(get(`/api/orders/${data.orderId}?t=${data.guestToken}`), { params: Promise.resolve({ id: data.orderId }) });
    expect(viaQuery.status).toBe(200);
    const wrong = await orderRoute(get(`/api/orders/${data.orderId}`, { 'x-guest-token': data.guestToken.replace(/.$/, (c: string) => (c === 'A' ? 'B' : 'A')) }), { params: Promise.resolve({ id: data.orderId }) });
    expect(wrong.status).toBe(404);
    // A token of one guest order never opens another order
    const other = await createPrintCheckout(buyer, signedInput(), 'http://x');
    const cross = await orderRoute(get(`/api/orders/${other.orderId}`, { 'x-guest-token': data.guestToken }), { params: Promise.resolve({ id: other.orderId! }) });
    expect(cross.status).toBe(404);
    // Signed out without a token: 401
    const none = await orderRoute(get(`/api/orders/${data.orderId}`), { params: Promise.resolve({ id: data.orderId }) });
    expect(none.status).toBe(401);
    const pay = await paymentRoute(get(`/api/payments/${data.referenceId}`, { 'x-guest-token': data.guestToken }), { params: Promise.resolve({ ref: data.referenceId }) });
    expect(pay.status).toBe(200);
    expect((await pay.json()).payment).toMatchObject({ guest: true, orderId: data.orderId });
    const payWrong = await paymentRoute(get(`/api/payments/${data.referenceId}`, { 'x-guest-token': 'x'.repeat(43) }), { params: Promise.resolve({ ref: data.referenceId }) });
    expect(payWrong.status).toBe(404);
  });
  it('a double click returns the same order with a fresh token (the old one stops working)', async () => {
    const body = guestBody();
    const a = await (await checkoutRoute(post('/api/checkout', body, { cookie: `fp_guest=${GUEST_ID}` }))).json();
    const b = await (await checkoutRoute(post('/api/checkout', body, { cookie: `fp_guest=${GUEST_ID}` }))).json();
    expect(b.orderId).toBe(a.orderId);
    expect(b.guestToken).not.toBe(a.guestToken);
    expect(await Order.countDocuments()).toBe(1);
    const old = await orderRoute(get(`/api/orders/${a.orderId}`, { 'x-guest-token': a.guestToken }), { params: Promise.resolve({ id: a.orderId }) });
    expect(old.status).toBe(404);
    const fresh = await orderRoute(get(`/api/orders/${a.orderId}`, { 'x-guest-token': b.guestToken }), { params: Promise.resolve({ id: a.orderId }) });
    expect(fresh.status).toBe(200);
  });
  it('after payment the receipt email carries the private link and pickup code; the sealed token is removed', async () => {
    const data = await (await checkoutRoute(post('/api/checkout', guestBody(), { cookie: `fp_guest=${GUEST_ID}` }))).json();
    const { sendInvoiceEmail } = await import('@/lib/invoiceEmail');
    await payAndSettle(data.referenceId);
    await runFulfilment(data.referenceId);
    const call = vi.mocked(sendInvoiceEmail).mock.calls.find((c) => (c[0] as any).orderId === data.orderId)!;
    expect(call[2]).toEqual({ guestLink: expect.stringContaining(`/orders/${data.orderId}?t=${data.guestToken}`) });
    const o = await Order.findOne({ orderId: data.orderId }).lean<any>();
    expect(o.paymentStatus).toBe('completed');
    expect(o.guestAccess.tokenSealed).toBeUndefined();
  });
});

describe('first-order sign-in discount', () => {
  const discounted = { subtotal: 4500, fee: 135, total: 4635, discount: 500 }; // ₹50 − 10% = ₹45 + 3%
  it('is applied once, recorded on the order, payment and account', async () => {
    const r = await createPrintCheckout(buyer, signedInput(), 'http://x', { firstOrderDiscount: true });
    expect(r.amounts).toEqual(discounted);
    expect(r.discount).toEqual({ kind: 'first_order', amountPaise: 500, percent: 10 });
    const p = await Payment.findOne({ referenceId: r.referenceId }).lean<any>();
    expect(p.discount).toEqual({ kind: 'first_order', amountPaise: 500, percent: 10 });
    const o = await Order.findOne({ orderId: r.orderId }).lean<any>();
    expect(o).toMatchObject({ amount: 45, discount: { kind: 'first_order', amountPaise: 500, percent: 10, phone: '9876543210' }, pricing: { subtotal: 45, fee: 1.35, total: 46.35, discount: 5 } });
    const u = await User.findById(buyer.id).lean<any>();
    expect(u.firstOrderDiscount).toMatchObject({ claimedAt: expect.any(Date), orderId: r.orderId });
    // While the first is unpaid, a second order is full price
    const second = await createPrintCheckout(buyer, signedInput(), 'http://x', { firstOrderDiscount: true });
    expect(second.amounts).toEqual({ subtotal: 5000, fee: 150, total: 5150 });
    expect(second.discount).toBeUndefined();
  });
  it('parallel checkouts: only one gets it', async () => {
    const results = await Promise.all(Array.from({ length: 4 }, () => createPrintCheckout(buyer, signedInput(), 'http://x', { firstOrderDiscount: true })));
    expect(results.filter((r) => r.discount).length).toBe(1);
    expect(results.filter((r) => r.amounts.total === 5150).length).toBe(3);
  });
  it('an expired (unpaid) payment releases it; once paid, the next order is full price', async () => {
    const first = await createPrintCheckout(buyer, signedInput(), 'http://x', { firstOrderDiscount: true });
    await markLinkClosed(await linkOf(first.referenceId), 'expired', 'webhook');
    expect((await User.findById(buyer.id).lean<any>()).firstOrderDiscount).toBeUndefined();
    const again = await createPrintCheckout(buyer, signedInput(), 'http://x', { firstOrderDiscount: true });
    expect(again.amounts).toEqual(discounted);
    await payAndSettle(again.referenceId);
    expect((await User.findById(buyer.id).lean<any>()).firstOrderDiscount).toMatchObject({ orderId: again.orderId, paidAt: expect.any(Date) });
    const next = await createPrintCheckout(buyer, signedInput(), 'http://x', { firstOrderDiscount: true });
    expect(next.amounts).toEqual({ subtotal: 5000, fee: 150, total: 5150 });
  });
  it('a failed link creation releases it', async () => {
    const { createPaymentLink } = await import('@/lib/payments/razorpayApi');
    vi.mocked(createPaymentLink).mockRejectedValueOnce(new Error('razorpay down'));
    await expect(createPrintCheckout(buyer, signedInput(), 'http://x', { firstOrderDiscount: true })).rejects.toMatchObject({ status: 502 });
    expect((await User.findById(buyer.id).lean<any>()).firstOrderDiscount).toBeUndefined();
  });
  it('is not given to an unverified email, a previous buyer, a used phone, COD or chat orders', async () => {
    await User.updateOne({ _id: buyer.id }, { emailVerified: false });
    expect((await createPrintCheckout(buyer, signedInput(), 'http://x', { firstOrderDiscount: true })).discount).toBeUndefined();
    await User.updateOne({ _id: buyer.id }, { emailVerified: true });
    // No opt-in (chat orders): full price
    expect((await createPrintCheckout(buyer, signedInput(), 'http://x')).discount).toBeUndefined();
    // Another account with the same phone already had it
    const other = await User.create({ name: 'Other', email: 'other@example.com', provider: 'google', emailVerified: true, phone: '+91 98765 43210' });
    const otherUser = { id: String(other._id), email: 'other@example.com', role: 'customer', name: 'Other' };
    const o = await createPrintCheckout(otherUser, signedInput({ files: files('other@example.com'), customerInfo: { name: 'O', phone: '9876543210', email: 'other@example.com' } }), 'http://x', { firstOrderDiscount: true });
    expect(o.discount).toBeDefined();
    expect((await createPrintCheckout(buyer, signedInput(), 'http://x', { firstOrderDiscount: true })).discount).toBeUndefined();
  });
  it('an earlier paid order (even refunded) means not eligible', async () => {
    await Order.collection.insertOne({ orderId: 'OLD1', userId: buyer.id, customerInfo: { name: 'B', phone: '1', email: buyer.email }, paymentStatus: 'refunded', status: 'refunded', amount: 10 });
    expect((await createPrintCheckout(buyer, signedInput(), 'http://x', { firstOrderDiscount: true })).discount).toBeUndefined();
  });
  it('template checkouts are never discounted', async () => {
    await User.collection.insertOne({ name: 'C', email: 'creator@example.com', role: 'customer' });
    await DynamicTemplate.collection.insertOne({ id: 'tpl1', name: 'Resume', isPublic: true, isPaid: true, price: 49, createdByType: 'user', createdByEmail: 'creator@example.com' });
    const r = await createTemplateCheckout(buyer, { idempotencyKey: 'tplkey-123456', templateId: 'tpl1', formData: { name: 'Buyer' } }, 'http://x');
    expect(r.amounts).toEqual({ subtotal: 4900, fee: 147, total: 5047 });
    expect((await User.findById(buyer.id).lean<any>()).firstOrderDiscount).toBeUndefined();
  });
  it('the partner share stays on the full printing amount; the platform share absorbs the discount', async () => {
    process.env.RAZORPAY_ROUTE_ENABLED = '1';
    const r = await createPrintCheckout(buyer, signedInput(), 'http://x', { firstOrderDiscount: true });
    expect(r.amounts.total).toBe(4635);
    expect(rz.created[0].transfers).toEqual([expect.objectContaining({ amount: 4500, on_hold: true })]); // 90% of ₹50
    const p = await Payment.findOne({ referenceId: r.referenceId }).lean<any>();
    expect(p.amounts).toMatchObject({ subtotal: 4500, partnerShare: 4500, platformShare: 0, discount: 500 });
  });
  it('a refund keeps it used', async () => {
    const r = await createPrintCheckout(buyer, signedInput(), 'http://x', { firstOrderDiscount: true });
    const paymentId = await payAndSettle(r.referenceId);
    const { refundId, amount } = await startRefund(r.referenceId, { reason: 'Shop closed', actor: 'admin@example.com' });
    await webhook(webhookRequest({ event: 'refund.processed', payload: { refund: { entity: { id: refundId, payment_id: paymentId, amount } } } }));
    expect((await Order.findOne({ orderId: r.orderId }).lean<any>()).paymentStatus).toBe('refunded');
    expect((await User.findById(buyer.id).lean<any>()).firstOrderDiscount).toMatchObject({ paidAt: expect.any(Date) });
    expect((await createPrintCheckout(buyer, signedInput(), 'http://x', { firstOrderDiscount: true })).discount).toBeUndefined();
  });
  it('the web checkout route applies it; the quote shows both options', async () => {
    signedIn(buyer);
    const q = await (await quoteRoute(get('/api/checkout/quote?printing=5000&delivery=0'))).json();
    expect(q).toMatchObject({ guest: { total: 5150 }, signedIn: { total: 4635, discountPaise: 500, percent: 10, eligible: true }, signedInUser: true });
    const res = await checkoutRoute(post('/api/checkout', signedInput()));
    expect((await res.json()).amounts.total).toBe(4635);
    const after = await (await quoteRoute(get('/api/checkout/quote?printing=5000&delivery=0'))).json();
    expect(after.signedIn).toMatchObject({ total: 5150, discountPaise: 0, eligible: false, reason: expect.any(String) });
    signedIn(null);
    const anon = await (await quoteRoute(get('/api/checkout/quote?printing=50000&delivery=4000'))).json();
    // ₹500 printing → 10% = ₹50, capped at ₹30; delivery not discounted
    expect(anon.signedIn).toMatchObject({ eligible: 'if_new', discountPaise: 3000, capped: true, subtotal: 51000 });
    expect(anon.guest).toMatchObject({ subtotal: 54000 });
    const cod = await (await quoteRoute(get('/api/checkout/quote?printing=5000&paymentMethod=cod'))).json();
    expect(cod.signedIn).toMatchObject({ eligible: false, discountPaise: 0 });
  });
});

describe('linking guest orders to an account', () => {
  it('claims by device token, and by verified email', async () => {
    const a = await (await checkoutRoute(post('/api/checkout', guestBody({ guest: { name: 'Asha', phone: '9876543210' } }), { cookie: `fp_guest=${GUEST_ID}` }))).json();
    const b = await (await checkoutRoute(post('/api/checkout', guestBody({ guest: { name: 'Asha', phone: '9876543210', email: 'buyer@example.com' } }), { cookie: `fp_guest=${GUEST_ID}` }))).json();
    const c = await (await checkoutRoute(post('/api/checkout', guestBody({ guest: { name: 'Zed', phone: '9876500000', email: 'someone@else.com' } }), { cookie: `fp_guest=${GUEST_ID}` }))).json();
    expect([a.success, b.success, c.success, a.error, c.error]).toEqual([true, true, true, undefined, undefined]);
    signedIn(buyer);
    const res = await claimRoute(post('/api/orders/claim', { tokens: [{ id: a.orderId, token: a.guestToken }, { id: c.orderId, token: 'wrong'.repeat(9) }] }));
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.claimed.sort()).toEqual([a.orderId, b.orderId].sort());
    const oa = await Order.findOne({ orderId: a.orderId }).lean<any>();
    expect(oa).toMatchObject({ userId: buyer.id, customerInfo: { email: buyer.email }, guestAccess: { claimedAt: expect.any(Date) } });
    expect((await Order.findOne({ orderId: c.orderId }).lean<any>()).userId).toBeUndefined();
    // Idempotent
    const again = await (await claimRoute(post('/api/orders/claim', { tokens: [{ id: a.orderId, token: a.guestToken }] }))).json();
    expect(again.claimed).toEqual([a.orderId]);
  });
  it('an unverified email does not link orders', async () => {
    await User.updateOne({ _id: buyer.id }, { emailVerified: false });
    await (await checkoutRoute(post('/api/checkout', guestBody({ guest: { name: 'Asha', phone: '9876543210', email: 'buyer@example.com' } }), { cookie: `fp_guest=${GUEST_ID}` }))).json();
    signedIn(buyer);
    const body = await (await claimRoute(post('/api/orders/claim', { tokens: [] }))).json();
    expect(body.claimed).toEqual([]);
  });
});
