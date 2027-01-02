import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// --- mocks: no Razorpay, Gemini, WSS, email -------------------------------------------
const rz = vi.hoisted(() => ({ created: [] as any[], seq: 0 }));
vi.mock('@/lib/payments/razorpayApi', () => ({
  createPaymentLink: vi.fn(async (input: any) => {
    rz.created.push(input);
    const id = `plink_${++rz.seq}`;
    return { id, short_url: `https://rzp.io/i/${id}`, status: 'created', amount: input.amount, reference_id: input.referenceId };
  }),
  cancelPaymentLink: vi.fn(async () => ({})),
  fetchPaymentLink: vi.fn(async () => null),
  fetchPaymentTransfers: vi.fn(async () => []),
  releaseTransfer: vi.fn(async () => ({})),
}));
vi.mock('@/lib/wssClient', () => ({ notifyPartnerChat: vi.fn(async () => ({ ok: true })), notifyPartnerJobs: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/jobs/emails', () => ({ sendShopDelayEmail: vi.fn(async () => true), sendRefundEmail: vi.fn(async () => true) }));
vi.mock('@/lib/invoiceEmail', () => ({ sendInvoiceEmail: vi.fn(async () => true) }));
vi.mock('@/lib/notificationService', () => ({ sendPaymentNotification: vi.fn(async () => true) }));
const session = vi.hoisted(() => ({ user: null as null | { id: string; email: string; name: string; role: string } }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => (session.user ? { user: session.user } : null)) }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
// /api/checkout's IP limiter needs Redis; the chat limits use their in-memory fallback
vi.mock('@/lib/ratelimit', () => ({ checkRateLimit: vi.fn(async () => null), orderCreationRateLimit: {}, getClientIdentifier: () => '127.0.0.1' }));
const afterQueue = vi.hoisted(() => [] as Array<() => unknown>);
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (fn: () => unknown) => afterQueue.push(fn) }));

import { POST as openOrderChat } from '@/app/api/chat/order/route';
import { POST as postEvent } from '@/app/api/chat/order/[conversationId]/events/route';
import { GET as getMessages } from '@/app/api/chat/conversations/[id]/messages/route';
import { POST as apiCheckout } from '@/app/api/checkout/route';
import { runFulfilment, settlePaid } from '@/lib/payments/fulfil';
import { syncOrderFromJob } from '@/lib/jobs/service';
import { resetMemoryLimits } from '@/lib/chat/limits';
import { signUploadReceipt } from '@/lib/uploads/receipt';
import ChatMessage from '@/models/ChatMessage';
import Conversation from '@/models/Conversation';
import Order from '@/models/Order';
import OrderDraft from '@/models/OrderDraft';
import Partner from '@/models/Partner';
import Payment from '@/models/Payment';
import User from '@/models/User';

const ALICE = { id: '64b7f0c2a1e4d5f6a7b8c9d1', email: 'alice@example.com', name: 'Alice', role: 'customer' };
const MALLORY = { id: '64b7f0c2a1e4d5f6a7b8c9d2', email: 'mallory@example.com', name: 'Mallory', role: 'customer' };

let mongo: MongoMemoryServer;
let partnerId = '';

const json = (url: string, body: unknown) => new NextRequest(`http://localhost${url}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const receipt = (pages: number, uid = ALICE.email, name = `doc${pages}.pdf`) =>
  signUploadReceipt({ url: `https://res.cloudinary.com/demo/${name}`, name, mime: 'application/pdf', size: 1000, pages, estimated: false, uid });

async function send(conversationId: string, body: unknown) {
  const res = await postEvent(json(`/api/chat/order/${conversationId}/events`, body), { params: Promise.resolve({ conversationId }) });
  return { status: res.status, data: await res.json() };
}

async function openChat(): Promise<string> {
  session.user = ALICE;
  const res = await openOrderChat(json('/api/chat/order', { partnerId }));
  const data = await res.json();
  expect(data.success).toBe(true);
  return data.conversationId;
}

async function drain() {
  while (afterQueue.length) await afterQueue.shift()!();
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('chatorder');
  process.env.NEXTAUTH_SECRET = 'x'.repeat(32);
  process.env.RAZORPAY_KEY_SECRET = 'rzp_secret_test';
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
  await Promise.all([Order.init(), Payment.init(), OrderDraft.init(), Conversation.init()]);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  resetMemoryLimits();
  rz.created.length = 0;
  afterQueue.length = 0;
  vi.stubEnv('GEMINI_API_KEY', '');
  session.user = ALICE;
  await User.create({ name: 'Alice', email: ALICE.email, phone: '9876543210', provider: 'google', emailVerified: true }).catch(() => undefined);
  const partner = await Partner.create({
    userId: 'shop-owner',
    businessName: 'Campus Prints',
    isActive: true,
    location: { type: 'Point', coordinates: [77, 28] },
    pricing: {
      printing: { a4: { blackAndWhite: { singleSided: 5, doubleSided: 8 }, color: { singleSided: 10, doubleSided: 15 } } },
      binding: { spiral: 30, perfect: 50, staple: 10 },
    },
    servicesOffered: {
      printing: { enabled: true, maxPaperSize: 'a4', supportsColor: true, supportsBlackAndWhite: true, supportsDoubleSided: true },
      binding: { enabled: true, types: { spiral: true, perfect: false, staple: false } },
    },
    cod: { enabled: true, allowAtPickupPoints: false, maxOrderAmount: 500, cashFee: 0 },
  });
  partnerId = String(partner._id);
});

/** Puts one 10-page file with 2 copies + spiral binding in the draft and quotes it. */
async function quotedChat() {
  const id = await openChat();
  const file = await send(id, { kind: 'file', receipt: receipt(10) });
  expect(file.status).toBe(200);
  await send(id, { kind: 'event', event: { type: 'option_set', changes: { copies: 2, binding: 'spiral' } } });
  const quote = await send(id, { kind: 'event', event: { type: 'confirm_quote' }, label: 'Get price' });
  expect(quote.data.draft.state).toBe('quoted');
  return { id, quote: quote.data.draft.quote };
}

const comparable = (o: any) => ({
  customerInfo: o.customerInfo,
  userId: o.userId,
  orderType: o.orderType,
  fileURLs: o.fileURLs,
  originalFileNames: o.originalFileNames,
  printingOptions: o.printingOptions,
  pricing: o.pricing,
  amount: o.amount,
  partnerId: o.partnerId,
  shopId: o.shopId,
  status: o.status,
  paymentStatus: o.paymentStatus,
  paymentMethod: o.paymentMethod,
  deliveryOption: { type: o.deliveryOption.type, partnerId: o.deliveryOption.partnerId, shopId: o.deliveryOption.shopId },
});

describe('chat order flow', () => {
  it('opening without a shop returns the assistant asking to choose one', async () => {
    const res = await openOrderChat(json('/api/chat/order', {}));
    const data = await res.json();
    expect(data.conversationId).toBeNull();
    expect(data.greeting.buttons[0].action).toEqual({ type: 'choose_shop' });
    session.user = null;
    expect((await openOrderChat(json('/api/chat/order', { partnerId }))).status).toBe(401);
  });

  it('greets a new chat once and shows the newest messages with the draft', async () => {
    const id = await openChat();
    await openChat(); // reopening does not greet again
    const res = await getMessages(new NextRequest(`http://localhost/api/chat/conversations/${id}/messages`), { params: Promise.resolve({ id }) });
    const data = await res.json();
    expect(data.messages).toHaveLength(1);
    expect(data.messages[0]).toMatchObject({ senderType: 'ai_bot', metadata: { kind: 'order_bot' } });
    expect(data.draft).toMatchObject({ state: 'collecting', items: [] });
    // Unchanged draft is not sent again
    const again = await (await getMessages(new NextRequest(`http://localhost/api/chat/conversations/${id}/messages?draftVersion=${data.draft.version}`), { params: Promise.resolve({ id }) })).json();
    expect(again.draft).toBeUndefined();
  });

  it('checkout from chat creates the same Order as /api/checkout for the same inputs', async () => {
    const { id, quote } = await quotedChat();
    // 10 pages × ₹5 × 2 + spiral ₹30 × 2 = ₹160 → +3% = ₹164.80
    expect(quote).toMatchObject({ subtotal: 16000, fee: 480, total: 16480 });
    const pay = await send(id, { kind: 'event', event: { type: 'choose_payment', method: 'online', quoteVersion: quote.version }, label: 'Pay ₹164.80' });
    expect(pay.data.draft).toMatchObject({ state: 'awaiting_payment', payment: { method: 'online', paymentUrl: 'https://rzp.io/i/plink_1' } });
    expect(rz.created[0]).toMatchObject({ amount: 16480 });
    const chatOrder = await Order.findOne({ orderId: pay.data.draft.orderId }).lean<any>();
    expect(chatOrder.chatConversationId).toBe(id);
    expect((await Conversation.findOne({ conversationId: id }).lean())?.orderId).toBe(chatOrder.orderId);

    // The web order page also offers the first-order sign-in discount; compare without it
    await User.updateOne({ email: ALICE.email }, { $set: { firstOrderDiscount: { claimedAt: new Date(), key: 'used-before' } } });
    const res = await apiCheckout(
      json('/api/checkout', {
        idempotencyKey: 'web-checkout-1',
        customerInfo: { name: 'Alice', phone: '9876543210', email: ALICE.email },
        files: [{ receipt: receipt(10), pageSize: 'A4', color: 'bw', sided: 'single', copies: 2, service: 'binding', bindingType: 'spiral', product: 'print_a4' }],
        delivery: { type: 'pickup', partnerId },
      })
    );
    const web = await res.json();
    expect(web.amounts).toEqual({ subtotal: 16000, fee: 480, total: 16480 });
    const webOrder = await Order.findOne({ orderId: web.orderId }).lean<any>();
    expect(comparable(chatOrder)).toEqual(comparable(webOrder));
    expect(webOrder.chatConversationId).toBeUndefined();
  });

  it('a double tap on Pay reuses the same order and link', async () => {
    const { id, quote } = await quotedChat();
    const event = { kind: 'event', event: { type: 'choose_payment', method: 'online', quoteVersion: quote.version } };
    const [a, b] = await Promise.all([send(id, event), send(id, event)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await Order.countDocuments()).toBe(1);
    expect(rz.created).toHaveLength(1);
  });

  it('posts Paid ✓ when the payment settles, then order status updates in the same thread', async () => {
    const { id, quote } = await quotedChat();
    const pay = await send(id, { kind: 'event', event: { type: 'choose_payment', method: 'online', quoteVersion: quote.version } });
    const ref = pay.data.draft.payment.referenceId;
    await settlePaid({ referenceId: ref, razorpayPaymentId: 'pay_1', amountPaid: 16480, source: 'webhook' });
    await runFulfilment(ref);
    const draft = await OrderDraft.findOne({ conversationId: id }).lean();
    expect(draft?.state).toBe('paid');
    const paid = await ChatMessage.findOne({ conversationId: id, body: /^Paid ✓/ }).lean();
    expect(paid?.metadata).toMatchObject({ kind: 'order_bot', cards: [{ type: 'payment', status: 'paid' }] });
    await syncOrderFromJob(draft!.orderId!, 'printing');
    await syncOrderFromJob(draft!.orderId!, 'printing');
    expect(await ChatMessage.countDocuments({ conversationId: id, body: /Printing order/ })).toBe(1);
    // Reopening the chat after a finished order starts the next one; the old draft keeps its order
    expect(await openChat()).toBe(id);
    const drafts = await OrderDraft.find({ conversationId: id }).sort({ seq: 1 }).lean();
    expect(drafts.map((d) => [d.seq, d.state, Boolean(d.orderId)])).toEqual([
      [1, 'paid', true],
      [2, 'collecting', false],
    ]);
    // Status updates for the first order still reach this thread
    await syncOrderFromJob(draft!.orderId!, 'printed');
    expect(await ChatMessage.exists({ conversationId: id, body: /is printed/ })).toBeTruthy();
  });

  it('Cash on pickup creates the COD order through the same checkout, in the same thread', async () => {
    const { id, quote } = await quotedChat();
    expect(quote.cod).toMatchObject({ eligible: true, total: 16000 });
    const cod = await send(id, { kind: 'event', event: { type: 'choose_payment', method: 'cod', quoteVersion: quote.version } });
    const order = await Order.findOne({ orderId: cod.data.draft.orderId }).lean<any>();
    expect(order).toMatchObject({ paymentMethod: 'cod', status: 'pending_cod_approval', amount: 160 });
    expect(rz.created).toHaveLength(0);
    // The COD prompt checkout posts lands in this chat, not a separate order chat
    expect(await Conversation.countDocuments()).toBe(1);
    expect(await ChatMessage.exists({ conversationId: id, 'metadata.kind': 'cod_requested' })).toBeTruthy();
    expect((await Conversation.findOne({ conversationId: id }).lean())?.codApprovalStatus).toBe('pending');
  });

  it('refuses options the shop does not offer, whatever the client sends', async () => {
    const id = await openChat();
    await send(id, { kind: 'file', receipt: receipt(4) });
    const r = await send(id, { kind: 'event', event: { type: 'option_set', changes: { binding: 'perfect' } } });
    expect(r.data.messages.at(-1).body).toMatch(/does not offer perfect binding/);
    expect(r.data.draft.items[0].options.bindingType).toBeUndefined();
    // Server-only events and unknown fields are rejected
    expect((await send(id, { kind: 'event', event: { type: 'payment_completed', orderId: 'X' } })).status).toBe(400);
    expect((await send(id, { kind: 'event', event: { type: 'option_set', changes: { price: 1 } } })).status).toBe(400);
  });

  it('rejects receipts of another user', async () => {
    const id = await openChat();
    const r = await send(id, { kind: 'file', receipt: receipt(3, MALLORY.email) });
    expect(r.status).toBe(400);
    expect(r.data.error).toMatch(/another user/);
  });

  it('a stranger cannot read or drive another customer’s chat or draft', async () => {
    const { id } = await quotedChat();
    session.user = MALLORY;
    expect((await send(id, { kind: 'event', event: { type: 'confirm_quote' } })).status).toBe(404);
    expect((await send(id, { kind: 'text', text: '5 copies' })).status).toBe(404);
    expect((await getMessages(new NextRequest(`http://localhost/api/chat/conversations/${id}/messages`), { params: Promise.resolve({ id }) })).status).toBe(403);
    session.user = null;
    expect((await send(id, { kind: 'event', event: { type: 'confirm_quote' } })).status).toBe(401);
  });
});

describe('free text', () => {
  it('rule-based parse without Gemini: "2 copies colour spiral"', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const id = await openChat();
    await send(id, { kind: 'file', receipt: receipt(6) });
    const r = await send(id, { kind: 'text', text: '2 copies colour spiral' });
    expect(r.data.draft.items[0].options).toMatchObject({ copies: 2, color: 'color', bindingType: 'spiral' });
    expect(r.data.messages[0]).toMatchObject({ senderType: 'customer', metadata: { kind: 'order_text', parsedBy: 'rules' } });
    expect(r.data.messages[1].body).toMatch(/^Got it: Colour/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('Gemini output is still validated against the shop and the schema', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key');
    const replies: unknown[] = [
      { isInstruction: true, sided: 'double', binding: 'perfect' }, // perfect binding is not offered
      { isInstruction: true, sided: 'double' },
      { isInstruction: true, copies: 500 }, // outside the schema
    ];
    const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      if (body.generationConfig?.responseSchema) {
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(replies.shift()) }] } }] });
      }
      return Response.json({ candidates: [{ content: { parts: [{ text: 'Support reply' }] } }] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const id = await openChat();
    await send(id, { kind: 'file', receipt: receipt(6) });

    const refused = await send(id, { kind: 'text', text: 'print on the reverse page too and glue the spine' });
    expect(refused.data.messages[0].metadata.parsedBy).toBe('gemini');
    expect(refused.data.messages[1].body).toMatch(/^Sorry, this shop does not offer perfect binding/);
    expect(refused.data.draft.items[0].options.sided).toBe('single');

    const ok = await send(id, { kind: 'text', text: 'print on the reverse page too' });
    expect(ok.data.draft.items[0].options.sided).toBe('double');

    await new Promise((r) => setTimeout(r, 3100)); // bot reply gap
    const invalid = await send(id, { kind: 'text', text: 'make that print a lot of sheets' });
    expect(invalid.data.draft.items[0].options.copies).toBe(1);
    // Not an order change: the support assistant answered instead
    expect(invalid.data.messages.at(-1)).toMatchObject({ senderType: 'ai_bot', metadata: { kind: 'ai_reply' } });
  }, 15_000);

  it('when staff paused the assistant, customer text gets no bot reply', async () => {
    const id = await openChat();
    await Conversation.updateOne({ conversationId: id }, { $set: { aiPausedUntil: new Date(Date.now() + 30 * 60_000) } });
    const r = await send(id, { kind: 'text', text: '2 copies' });
    expect(r.data.paused).toBe(true);
    expect(r.data.messages).toHaveLength(1);
    expect(r.data.messages[0].senderType).toBe('customer');
  });

  it('per-conversation rate limit applies to order events', async () => {
    const id = await openChat();
    const results = await Promise.all(Array.from({ length: 22 }, () => send(id, { kind: 'event', event: { type: 'start' } })));
    expect(results.filter((r) => r.status === 429)).toHaveLength(2);
  });
});

describe('status hooks', () => {
  it('shop status changes reach the chat thread', async () => {
    const { id, quote } = await quotedChat();
    const pay = await send(id, { kind: 'event', event: { type: 'choose_payment', method: 'online', quoteVersion: quote.version } });
    const ref = pay.data.draft.payment.referenceId;
    await settlePaid({ referenceId: ref, razorpayPaymentId: 'pay_2', amountPaid: 16480, source: 'webhook' });
    await runFulfilment(ref);
    const { postChatOrderStatus } = await import('@/lib/chatOrder/service');
    await postChatOrderStatus(pay.data.draft.orderId, 'ready_for_pickup');
    const msg = await ChatMessage.findOne({ conversationId: id, 'metadata.cards.type': 'order_status' }).lean();
    expect(msg?.body).toMatch(/ready for pickup at /);
    await drain();
  });
});
