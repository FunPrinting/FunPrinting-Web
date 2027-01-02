import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Template creator payouts through Razorpay Route (docs/PAYOUTS.md). Razorpay is mocked at
 * the API module (links, transfers, reversals, refunds); MongoDB is real (in memory).
 */
const CREATOR_ACC = 'acc_CREATOR0000001';
const SHOP_ACC = 'acc_SHOP000000001';
const rz = vi.hoisted(() => ({
  links: new Map<string, any>(),
  created: [] as any[],
  refunds: [] as any[],
  released: [] as string[],
  reversals: [] as Array<{ transferId: string; amount: number }>,
  reverseFails: false,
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
  fetchOrderPayments: vi.fn(async () => []),
  fetchRefund: vi.fn(),
  refundPayment: vi.fn(async (paymentId: string, amount: number, opts: any) => {
    const r = { id: `rfnd_${++rz.seq}`, amount, status: 'pending', paymentId, opts };
    rz.refunds.push(r);
    return r;
  }),
  // The transfers Razorpay created from the link's options.order.transfers
  fetchPaymentTransfers: vi.fn(async () => {
    const last = rz.created.at(-1);
    return (last?.transfers ?? []).map((t: any, i: number) => ({ id: `trf_${t.account === CREATOR_ACC ? 'creator' : 'shop'}_${i}`, recipient: t.account, amount: t.amount, on_hold: true }));
  }),
  releaseTransfer: vi.fn(async (id: string) => {
    rz.released.push(id);
    return { id };
  }),
  reverseTransfer: vi.fn(async (transferId: string, amount: number) => {
    if (rz.reverseFails) throw new Error('Reverse transfer failed: insufficient balance');
    rz.reversals.push({ transferId, amount });
    return { id: `rvrsl_${rz.reversals.length}`, transfer_id: transferId, amount };
  }),
}));
const afterQueue = vi.hoisted(() => [] as Array<() => unknown>);
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (fn: () => unknown) => afterQueue.push(fn) }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
const caller = vi.hoisted(() => ({ user: null as null | { id: string; email: string; role: string; name?: string } }));
vi.mock('@/lib/authz', async (orig) => {
  const actual = await orig<typeof import('@/lib/authz')>();
  const { NextResponse } = await import('next/server');
  return { ...actual, requireUser: vi.fn(async () => caller.user ?? NextResponse.json({ error: 'Authentication required' }, { status: 401 })) };
});
vi.mock('@/lib/ratelimit', () => ({ checkRateLimit: vi.fn(async () => null), getClientIdentifier: () => '203.0.113.9', generationRateLimit: {} }));
// Document generation itself is not under test here
vi.mock('@/lib/documents/templates', async (orig) => ({
  ...(await orig<typeof import('@/lib/documents/templates')>()),
  loadTemplateDocx: vi.fn(async () => ({ template: { name: 'T' }, docx: Buffer.from('docx'), engine: 'classic', fields: [], versionN: 1 })),
}));
vi.mock('@/lib/docxProcessor', async (orig) => ({ ...(await orig<typeof import('@/lib/docxProcessor')>()), fillDocxTemplate: vi.fn(async () => Buffer.from('filled')) }));
vi.mock('@/lib/documents/generatedFiles', () => ({ uploadGeneratedFile: vi.fn(async () => 'https://files.example/f') }));
vi.mock('@/lib/jobStore', () => ({ jobStore: { set: vi.fn(async () => {}), get: vi.fn() }, JobStoreError: class JobStoreError extends Error {}, redis: {} }));
vi.mock('@/lib/documents/convert', async (orig) => ({ ...(await orig<typeof import('@/lib/documents/convert')>()), docxToPdf: vi.fn(async () => ({ pdf: Buffer.from('%PDF-'), provider: 'gotenberg' })) }));

import { createTemplateCheckout } from '@/lib/payments/templateCheckout';
import { createLinkForPayment, newPaymentAttempt } from '@/lib/payments/links';
import { runFulfilment } from '@/lib/payments/fulfil';
import { syncPaymentFromRazorpay } from '@/lib/payments/reconcile';
import { applyRefundProcessed, releaseCreatorTransfer, startRefund } from '@/lib/payments/refunds';
import { POST as generate } from '@/app/api/templates/generate-fill-pdf/route';
import Payment from '@/models/Payment';
import CreatorEarning from '@/models/CreatorEarning';
import DynamicTemplate from '@/models/DynamicTemplate';
import User from '@/models/User';

const buyer = { id: '64b7f0c2a1e4d5f6a7b8c9d0', email: 'buyer@example.com', role: 'customer', name: 'Buyer' };
let mongo: MongoMemoryServer;

async function drainAfter() {
  while (afterQueue.length) await afterQueue.shift()!();
}

async function creatorWith(payout?: { status: 'active' | 'pending' | 'failed' }) {
  const { insertedId } = await User.collection.insertOne({
    name: 'Creator',
    email: 'creator@example.com',
    role: 'customer',
    ...(payout
      ? { creatorPayout: { method: 'upi', display: 'cr••••@okaxis', beneficiaryName: 'Creator Name', status: payout.status, linkedAccountId: CREATOR_ACC, updatedAt: new Date() } }
      : {}),
  });
  return insertedId;
}

async function sell(templateId: string) {
  await DynamicTemplate.collection.insertOne({ id: templateId, name: 'Resume', isPublic: true, isPaid: true, price: 49, createdByType: 'user', createdByEmail: 'creator@example.com' });
  const r = await createTemplateCheckout(buyer, { idempotencyKey: `key-${templateId}`, templateId, formData: { name: 'Buyer' } }, 'http://x');
  const p = await Payment.findOne({ referenceId: r.referenceId }).lean<any>();
  const link = rz.links.get(p.razorpay.paymentLinkId);
  const paymentId = `pay_${link.id}`;
  link.status = 'paid';
  link.amount_paid = link.amount;
  link.payments = [{ payment_id: paymentId, amount: link.amount, status: 'captured', method: 'upi' }];
  await syncPaymentFromRazorpay(r.referenceId, 'reconcile');
  await runFulfilment(r.referenceId);
  return { referenceId: r.referenceId, paymentId };
}

function generateRequest(templateId: string, paymentRef: string) {
  return new NextRequest('http://localhost/api/templates/generate-fill-pdf', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ templateId, formData: { name: 'ignored' }, paymentRef }),
  });
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('creator-route');
  process.env.NEXTAUTH_SECRET = 'x'.repeat(32);
  process.env.LOG_LEVEL = 'silent';
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
  await Promise.all([Payment.init(), CreatorEarning.init()]);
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
  rz.released.length = 0;
  rz.reversals.length = 0;
  rz.reverseFails = false;
  afterQueue.length = 0;
  caller.user = buyer;
  process.env.RAZORPAY_ROUTE_ENABLED = '1';
});

describe('creator share by Razorpay Route', () => {
  it('a sale sends the creator share as a held transfer; the earning is "transferred" with the transfer id', async () => {
    await creatorWith({ status: 'active' });
    const { referenceId, paymentId } = await sell('tplA');
    // ₹49 subtotal, 20% commission: creator gets 3920 paise
    expect(rz.created).toHaveLength(1);
    expect(rz.created[0].transfers).toEqual([
      { account: CREATOR_ACC, amount: 3920, currency: 'INR', notes: { templateId: 'tplA', referenceId }, linked_account_notes: ['templateId'], on_hold: true },
    ]);
    const p = await Payment.findOne({ referenceId }).lean<any>();
    expect(p).toMatchObject({ creatorAccountId: CREATOR_ACC, amounts: { creatorShare: 3920, platformShare: 980 }, razorpay: { creatorTransferId: 'trf_creator_0' } });
    expect(await CreatorEarning.findOne({ razorpayPaymentId: paymentId }).lean()).toMatchObject({
      status: 'transferred',
      razorpayTransferId: 'trf_creator_0',
      amount: 39.2,
      payoutMethod: 'upi',
      payoutDestination: 'cr••••@okaxis',
    });
    // Held until the document exists
    expect(rz.released).toEqual([]);
  });

  it('a pending (still verifying) linked account also gets the transfer; a failed one does not', async () => {
    await creatorWith({ status: 'pending' });
    await sell('tplPend');
    expect(rz.created[0].transfers?.[0]).toMatchObject({ account: CREATOR_ACC, amount: 3920 });
    await User.updateOne({ email: 'creator@example.com' }, { $set: { 'creatorPayout.status': 'failed' } });
    await sell('tplFail');
    expect(rz.created[1].transfers).toBeUndefined();
  });

  it('the held transfer is released once the buyer generates the document', async () => {
    await creatorWith({ status: 'active' });
    const { referenceId, paymentId } = await sell('tplGen');
    const res = await generate(generateRequest('tplGen', referenceId));
    expect(res.status).toBe(200);
    await drainAfter();
    expect(rz.released).toEqual(['trf_creator_0']);
    expect((await Payment.findOne({ referenceId }).lean<any>()).razorpay.creatorTransferReleased).toBe(true);
    expect((await CreatorEarning.findOne({ razorpayPaymentId: paymentId }).lean<any>()).transferReleasedAt).toBeInstanceOf(Date);
    // A second generation (retry) does not release again
    await generate(generateRequest('tplGen', referenceId));
    await drainAfter();
    expect(await releaseCreatorTransfer(referenceId)).toBe('already');
    expect(rz.released).toEqual(['trf_creator_0']);
  });

  it('reconcile releases a held creator transfer if the release after generation was missed', async () => {
    await creatorWith({ status: 'active' });
    const { referenceId } = await sell('tplRec');
    const { reconcilePayments } = await import('@/lib/payments/reconcile');
    await reconcilePayments();
    expect(rz.released).toEqual([]); // no document yet
    await Payment.updateOne({ referenceId }, { $set: { 'template.generationCount': 1 } });
    await reconcilePayments();
    expect(rz.released).toEqual(['trf_creator_0']);
  });

  it('no linked account: no transfer, the earning stays pending for a manual payout', async () => {
    await creatorWith();
    const { referenceId, paymentId } = await sell('tplNone');
    expect(rz.created[0].transfers).toBeUndefined();
    expect((await Payment.findOne({ referenceId }).lean<any>()).creatorAccountId).toBeUndefined();
    expect(await CreatorEarning.findOne({ razorpayPaymentId: paymentId }).lean()).toMatchObject({ status: 'pending', amount: 39.2 });
    expect(await releaseCreatorTransfer(referenceId)).toBe('none');
  });

  it('Route switched off (RAZORPAY_ROUTE_ENABLED unset): pending, even with a linked account', async () => {
    delete process.env.RAZORPAY_ROUTE_ENABLED;
    await creatorWith({ status: 'active' });
    const { paymentId } = await sell('tplOff');
    expect(rz.created[0].transfers).toBeUndefined();
    expect((await CreatorEarning.findOne({ razorpayPaymentId: paymentId }).lean<any>()).status).toBe('pending');
  });

  it('a partial refund reverses the creator transfer pro rata; the rest of the subtotal reverses what is left', async () => {
    await creatorWith({ status: 'active' });
    const { referenceId, paymentId } = await sell('tplRefund');
    // Paid 5047 (4900 + 147 fee). Refund 1000: creator keeps round(3920 × 4047 / 5047) = 3143 → reverse 777
    const first = await startRefund(referenceId, { amountPaise: 1000, reason: 'goodwill', actor: 'admin@example.com' });
    expect(rz.reversals).toEqual([{ transferId: 'trf_creator_0', amount: 777 }]);
    // The creator transfer is reversed explicitly, not with reverse_all
    expect(rz.refunds[0].opts.reverseAll).toBe(false);
    await applyRefundProcessed({ id: first.refundId, payment_id: paymentId, amount: 1000 });
    expect(await CreatorEarning.findOne({ razorpayPaymentId: paymentId }).lean()).toMatchObject({ status: 'transferred', amount: 31.43, originalAmount: 39.2 });
    expect((await Payment.findOne({ referenceId }).lean<any>()).razorpay.creatorTransferReversed).toBe(777);
    // The rest of the subtotal (3900): a full refund, the creator keeps nothing → reverse 3143
    const second = await startRefund(referenceId, { amountPaise: 3900, reason: 'cancelled', actor: 'admin@example.com' });
    expect(rz.reversals[1]).toEqual({ transferId: 'trf_creator_0', amount: 3143 });
    await applyRefundProcessed({ id: second.refundId, payment_id: paymentId, amount: 3900 });
    const p = await Payment.findOne({ referenceId }).lean<any>();
    expect(p).toMatchObject({ status: 'refunded', razorpay: { creatorTransferReversed: 3920 } });
    expect(p.needsReview).toBeFalsy();
    expect((await CreatorEarning.findOne({ razorpayPaymentId: paymentId }).lean<any>()).status).toBe('cancelled');
    // Fully reversed: nothing left to release
    expect(await releaseCreatorTransfer(referenceId)).toBe('none');
  });

  it('a failed reversal still refunds the buyer and flags the amount to recover', async () => {
    await creatorWith({ status: 'active' });
    const { referenceId } = await sell('tplRevFail');
    rz.reverseFails = true;
    await startRefund(referenceId, { reason: 'cancelled', actor: 'a' });
    expect(rz.refunds).toHaveLength(1);
    expect((await Payment.findOne({ referenceId }).lean<any>()).needsReview).toMatch(/reversal of ₹39\.2 failed/);
  });

  it('the creator buying their own template is still refused (no link, no transfer)', async () => {
    await creatorWith({ status: 'active' });
    await DynamicTemplate.collection.insertOne({ id: 'tplOwn', name: 'Own', isPublic: true, isPaid: true, price: 49, createdByType: 'user', createdByEmail: 'creator@example.com' });
    const creator = { id: '64b7f0c2a1e4d5f6a7b8c9d1', email: 'creator@example.com', role: 'customer', name: 'Creator' };
    const err = await createTemplateCheckout(creator, { idempotencyKey: 'own-key-123', templateId: 'tplOwn', formData: {} }, 'http://x').catch((e) => e);
    expect(err).toMatchObject({ status: 409, code: 'own_template' });
    expect(rz.created).toHaveLength(0);
  });

  it('partner transfers are unchanged: print payments carry only the shop transfer', async () => {
    const payment = await newPaymentAttempt.create({
      purpose: 'print_order',
      user: buyer,
      orderId: 'ORD100000001',
      totals: { subtotal: 5000, fee: 150, total: 5150 },
      partner: { id: 'shop1', accountId: SHOP_ACC },
    });
    await createLinkForPayment(payment, { description: 'Print', customer: { email: buyer.email }, requestOrigin: 'http://x' });
    expect(rz.created[0].transfers).toEqual([
      { account: SHOP_ACC, amount: payment.amounts.partnerShare, currency: 'INR', notes: { orderId: 'ORD100000001', referenceId: payment.referenceId }, linked_account_notes: ['orderId'], on_hold: true },
    ]);
    expect(payment.creatorAccountId).toBeUndefined();
  });
});
