import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// --- mocks ---------------------------------------------------------------------

vi.mock('@/lib/wssClient', () => ({
  notifyPartnerJobs: vi.fn(async () => ({ ok: true, delivered: 1 })),
  notifyPartnerChat: vi.fn(async () => ({ ok: true, delivered: 1 })),
  disconnectDevice: vi.fn(async () => ({ ok: true, delivered: 1 })),
}));
vi.mock('@/lib/jobs/emails', () => ({ sendShopDelayEmail: vi.fn(async () => true), sendRefundEmail: vi.fn(async () => true) }));
vi.mock('@/lib/invoiceEmail', () => ({ sendInvoiceEmail: vi.fn(async () => true) }));
vi.mock('@/lib/notificationService', () => ({ sendPaymentNotification: vi.fn(async () => true) }));
vi.mock('@/lib/payments/refunds', () => ({
  requestRefund: vi.fn(async () => 'rfnd_1'),
  releasePartnerTransfer: vi.fn(async () => 'released'),
}));
const partnerAuth = vi.hoisted(() => ({ id: '' }));
vi.mock('@/lib/authz', () => ({
  resolvePartnerRequest: vi.fn(async () => ({ partner: { _id: partnerAuth.id, businessName: 'Campus Prints' }, userId: 'owner', deviceId: 'dev_station' })),
}));
const afterQueue = vi.hoisted(() => [] as Array<() => unknown>);
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (fn: () => unknown) => { afterQueue.push(fn); } }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));

import { runFulfilment } from '@/lib/payments/fulfil';
import { claimJob, createJobForOrder, reportJob, MAX_PRINT_FAILURES, resendJob } from '@/lib/jobs/service';
import { cancelJob } from '@/lib/jobs/deadlines';
import { appendChatMessage, ensureOrderConversation } from '@/lib/chat/service';
import { settleBackground } from '@/lib/push/background';
import { markStationSeen, notifyCustomerOrderStatus, notifyPartnerCodRequest, pushOrderStatus, STATION_FRESH_MS } from '@/lib/push/notify';
import { partnerContext } from '@/lib/jobs/http';
import { PATCH as patchOrder } from '@/app/api/partner/orders/[orderId]/route';
import { POST as codAction } from '@/app/api/partner/orders/[orderId]/cod/route';
import Conversation from '@/models/Conversation';
import ChatMessage from '@/models/ChatMessage';
import CustomerDevice from '@/models/CustomerDevice';
import Order from '@/models/Order';
import Partner from '@/models/Partner';
import PartnerDevice from '@/models/PartnerDevice';
import Payment from '@/models/Payment';
import PrintJob from '@/models/PrintJob';
import PushNotification from '@/models/PushNotification';
import Shop from '@/models/Shop';
import User from '@/models/User';

const CUSTOMER_TOKEN = 'ExponentPushToken[customer0000000000001]';
const PHONE_IDLE = 'ExponentPushToken[partneridle0000000001]';
const PHONE_STATION = 'ExponentPushToken[partnerstation0000001]';
const PHONE_NO_ORDERS = 'ExponentPushToken[partnernoorders00001]';
const PHONE_NO_CHAT = 'ExponentPushToken[partnernochat0000001]';

let mongo: MongoMemoryServer;
let partnerId = '';
let shopId = '';
let userId = '';
let seq = 0;

type Sent = { to: string; title: string; body: string; data: Record<string, string>; priority: string; channelId: string };
const sent: Sent[] = [];
const byToken = (token: string) => sent.filter((m) => m.to === token);
const kinds = (token: string) => byToken(token).map((m) => m.data.kind);

async function drain() {
  for (let i = 0; i < 20; i++) {
    while (afterQueue.length) await afterQueue.shift()!();
    await settleBackground();
    if (!afterQueue.length) return;
  }
}

async function phone(deviceId: string, token: string, extra: Record<string, unknown> = {}) {
  return PartnerDevice.create({
    deviceId, partnerId, userId: 'owner', name: deviceId, platform: 'mobile',
    refreshTokenHash: `h_${deviceId}`, refreshExpiresAt: new Date(Date.now() + 86400_000), lastSeenAt: new Date(),
    expoPushToken: token, pushPlatform: 'android', ...extra,
  });
}

async function order(over: Record<string, unknown> = {}) {
  const o = await new Order({
    customerInfo: { name: 'Asha', phone: '9876543210', email: 'asha@example.com' },
    userId,
    orderType: 'file',
    fileURL: 'https://f/a.pdf',
    fileURLs: ['https://f/a.pdf'],
    originalFileNames: ['a.pdf'],
    fileTypes: ['application/pdf'],
    printingOptions: { pageSize: 'A4', color: 'bw', sided: 'single', copies: 1, pageCount: 3 },
    deliveryOption: {
      type: 'pickup', partnerId, shopId,
      pickupLocation: { _id: 'pp1', name: 'North Gate', address: 'Campus', lat: 28, lng: 77 },
      scheduledSlot: { date: '2026-01-10', slotId: 's1', label: '4–5 pm', startTime: '16:00', endTime: '17:00', target: 'pickup_point' },
    },
    partnerId,
    shopId,
    amount: 50,
    paymentStatus: 'completed',
    status: 'paid',
    orderStatus: 'pending',
    paymentRef: `REF${++seq}`,
    paidAt: new Date(),
    ...over,
  }).save();
  return o.orderId as string;
}

const params = (orderId: string) => ({ params: Promise.resolve({ orderId }) });
const patch = (orderId: string, body: unknown) =>
  patchOrder(new NextRequest(`http://localhost/api/partner/orders/${orderId}`, { method: 'PATCH', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), params(orderId));
const cod = (orderId: string, body: unknown) =>
  codAction(new NextRequest(`http://localhost/api/partner/orders/${orderId}/cod`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), params(orderId));

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('push');
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
  await Promise.all([PushNotification.init(), Order.init(), PrintJob.init(), Conversation.init()]);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  sent.length = 0;
  afterQueue.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (!String(url).startsWith('https://exp.host/')) throw new Error(`unexpected fetch ${url}`);
    const body = JSON.parse(String(init.body));
    if (String(url).endsWith('/getReceipts')) return new Response(JSON.stringify({ data: {} }));
    sent.push(...body);
    return new Response(JSON.stringify({ data: body.map((_m: unknown, i: number) => ({ status: 'ok', id: `t${sent.length}_${i}` })) }), { status: 200 });
  }));
  partnerId = String((await Partner.create({ userId: 'owner', businessName: 'Campus Prints', isActive: true, acceptanceMode: 'auto', location: { type: 'Point', coordinates: [77, 28] } }))._id);
  partnerAuth.id = partnerId;
  shopId = String((await Shop.create({ partnerId, name: 'North Gate Prints', code: `S${++seq}X` }))._id);
  userId = String((await User.create({ name: 'Asha', email: 'asha@example.com', provider: 'email', emailVerified: true }))._id);
  await CustomerDevice.create({
    deviceId: 'cdev_1', userId, name: 'Pixel', platform: 'android',
    refreshTokenHash: 'ch', refreshExpiresAt: new Date(Date.now() + 86400_000), lastSeenAt: new Date(),
    expoPushToken: CUSTOMER_TOKEN, pushPlatform: 'android',
  });
  await phone('dev_idle', PHONE_IDLE);
  await phone('dev_station', PHONE_STATION, { stationSeenAt: new Date() });
  await phone('dev_no_orders', PHONE_NO_ORDERS, { pushPrefs: { newOrders: false, chat: true } });
  await phone('dev_no_chat', PHONE_NO_CHAT, { pushPrefs: { newOrders: true, chat: false } });
});

// -------------------------------------------------------------------------------

describe('customer: order status, once each, at the real hooks', () => {
  it('payment received (fulfilment) and the new job to idle partner phones only', async () => {
    const orderId = await order({ status: 'pending_payment', paymentStatus: 'pending', paidAt: undefined });
    const ref = `PAY${seq}`;
    await Payment.create({
      referenceId: ref, purpose: 'print_order', userEmail: 'asha@example.com', orderId,
      amounts: { subtotal: 5000, fee: 150, total: 5150 }, expiresAt: new Date(Date.now() + 3600_000),
      status: 'paid', paidAt: new Date(), amountPaid: 5150, razorpay: { paymentId: 'pay_1' },
    });
    expect((await runFulfilment(ref)).done).toBe(true);
    await drain();

    expect(byToken(CUSTOMER_TOKEN)).toEqual([
      expect.objectContaining({
        title: 'Payment received',
        body: `Order ${orderId} at North Gate Prints is paid. We'll let you know when it's printing.`,
        data: { url: `funprinting://orders/${orderId}`, kind: 'order_paid', orderId },
        channelId: 'orders',
      }),
    ]);
    // New job: the station phone (fresh heartbeat) and the phone that turned new orders off get nothing
    expect(kinds(PHONE_IDLE)).toEqual(['new_order']);
    expect(kinds(PHONE_NO_CHAT)).toEqual(['new_order']);
    expect(byToken(PHONE_STATION)).toEqual([]);
    expect(byToken(PHONE_NO_ORDERS)).toEqual([]);
    expect(byToken(PHONE_IDLE)[0]).toMatchObject({
      title: 'New order to print',
      priority: 'high',
      data: { url: '/', kind: 'new_order', orderId },
    });
    expect(byToken(PHONE_IDLE)[0].body).toBe(`Order ${orderId} at North Gate Prints is ready to print. Slot: 4–5 pm.`);

    // Reported again (reconcile, a repeated job creation): nothing new
    await createJobForOrder(orderId);
    pushOrderStatus(orderId, 'paid');
    await drain();
    expect(kinds(CUSTOMER_TOKEN)).toEqual(['order_paid']);
    expect(kinds(PHONE_IDLE)).toEqual(['new_order']);
  });

  it('printing started (device report), sent once despite heartbeats', async () => {
    const orderId = await order();
    const job = await createJobForOrder(orderId);
    const device = { partnerId, deviceId: 'dev_station' };
    await claimJob(device, job.jobId);
    await reportJob(job.jobId, device, 'printing');
    await reportJob(job.jobId, device, 'printing');
    await drain();
    expect(kinds(CUSTOMER_TOKEN)).toEqual(['order_printing']);
    expect(byToken(CUSTOMER_TOKEN)[0].body).toBe(`North Gate Prints is printing order ${orderId}.`);
  });

  it('ready for pickup with place and slot, then completed (partner order updates)', async () => {
    const orderId = await order({ status: 'printed', orderStatus: 'printed' });
    expect((await patch(orderId, { status: 'ready_for_pickup' })).status).toBe(200);
    await drain();
    expect(byToken(CUSTOMER_TOKEN)).toEqual([
      expect.objectContaining({
        title: 'Ready for pickup',
        body: `Order ${orderId} is ready for pickup at North Gate, 4–5 pm.`,
        data: { url: `funprinting://orders/${orderId}`, kind: 'order_ready', orderId },
      }),
    ]);
    // same status again is a no-op; a direct repeat of the intent is deduped
    expect((await (await patch(orderId, { status: 'ready_for_pickup' })).json()).unchanged).toBe(true);
    expect(await notifyCustomerOrderStatus(orderId, 'ready_for_pickup')).toBe('duplicate');
    expect((await patch(orderId, { status: 'completed' })).status).toBe(200);
    await drain();
    expect(kinds(CUSTOMER_TOKEN)).toEqual(['order_ready', 'order_completed']);
  });

  it('out for delivery (shop delivery)', async () => {
    const orderId = await order({
      status: 'printed', orderStatus: 'printed',
      deliveryOption: { type: 'delivery', method: 'shop', partnerId, shopId, address: 'Hostel 4', handover: { code: '1234', attempts: 0 } },
    });
    expect((await patch(orderId, { status: 'dispatched' })).status).toBe(200);
    await drain();
    expect(byToken(CUSTOMER_TOKEN)).toEqual([expect.objectContaining({ title: 'Out for delivery', body: `Order ${orderId} from North Gate Prints is on the way.` })]);
  });

  it('cancelled with refund, and the later refund is not a second notification', async () => {
    const orderId = await order();
    await createJobForOrder(orderId);
    await cancelJob(orderId, { reason: 'The print shop could not take your order.', actor: 'system', refund: true });
    await drain();
    expect(byToken(CUSTOMER_TOKEN)).toEqual([
      expect.objectContaining({
        title: 'Order cancelled',
        body: `Order ${orderId} at North Gate Prints was cancelled. The print shop could not take your order. Your refund is on its way.`,
        data: { url: `funprinting://orders/${orderId}`, kind: 'order_cancelled', orderId },
      }),
    ]);
    pushOrderStatus(orderId, 'refunded');
    await drain();
    expect(kinds(CUSTOMER_TOKEN)).toEqual(['order_cancelled']);
  });

  it('COD approved / declined', async () => {
    const a = await order({ paymentMethod: 'cod', paymentStatus: 'cod_pending', status: 'pending_cod_approval', paidAt: undefined, paymentRef: undefined });
    const b = await order({ paymentMethod: 'cod', paymentStatus: 'cod_pending', status: 'pending_cod_approval', paidAt: undefined, paymentRef: undefined });
    expect((await cod(a, { action: 'approve' })).status).toBe(200);
    expect((await cod(b, { action: 'decline', reason: 'We are closed today.' })).status).toBe(200);
    await drain();
    const mine = byToken(CUSTOMER_TOKEN);
    expect(mine.map((m) => [m.data.kind, m.data.orderId])).toEqual([['cod_approved', a], ['cod_declined', b]]);
    expect(mine[1].body).toBe(`North Gate Prints declined Cash on Pickup for order ${b}: We are closed today. You can still order and pay online.`);
    // the shop approved it itself, so its print job is not announced again
    expect(kinds(PHONE_IDLE)).toEqual([]);
  });

  it('sends nothing (and records nothing) when the customer has no token', async () => {
    await CustomerDevice.updateMany({}, { $unset: { expoPushToken: '' } });
    const orderId = await order({ status: 'printed', orderStatus: 'printed' });
    await patch(orderId, { status: 'ready_for_pickup' });
    await drain();
    expect(byToken(CUSTOMER_TOKEN)).toEqual([]);
    expect(await PushNotification.countDocuments({ audience: 'customer' })).toBe(0);
  });

  it('skips signed-out and expired customer devices', async () => {
    await CustomerDevice.updateOne({ deviceId: 'cdev_1' }, { $set: { refreshExpiresAt: new Date(Date.now() - 1000) } });
    const orderId = await order({ status: 'printed', orderStatus: 'printed' });
    expect(await notifyCustomerOrderStatus(orderId, 'ready_for_pickup')).toBe('no_tokens');
  });
});

describe('chat messages', () => {
  it('shop → customer (throttled per conversation), order assistant status posts skipped', async () => {
    const orderId = await order();
    const conv = await ensureOrderConversation({ orderId });
    await appendChatMessage({ conversationId: conv.conversationId, senderType: 'partner', senderId: partnerId, senderName: 'Campus Prints', body: 'Your file has a blank page 3, print it anyway?' });
    await appendChatMessage({ conversationId: conv.conversationId, senderType: 'partner', senderId: partnerId, senderName: 'Campus Prints', body: 'Also, staples?' });
    await appendChatMessage({ conversationId: conv.conversationId, senderType: 'ai_bot', senderId: 'order_assistant', senderName: 'Assistant', body: '✅ Ready', metadata: { kind: 'order_bot' } });
    await appendChatMessage({ conversationId: conv.conversationId, senderType: 'system', senderId: 'system', senderName: 'FunPrinting', body: 'COD approved' });
    await drain();
    expect(byToken(CUSTOMER_TOKEN)).toEqual([
      expect.objectContaining({
        title: 'Campus Prints',
        body: 'Your file has a blank page 3, print it anyway?',
        channelId: 'chat',
        data: { url: `funprinting://chat/${conv.conversationId}`, kind: 'chat_message', conversationId: conv.conversationId, orderId },
      }),
    ]);
    expect(await ChatMessage.countDocuments()).toBeGreaterThanOrEqual(4);
  });

  it('customer → partner phones that want chat (station phones too), not button taps', async () => {
    const orderId = await order();
    const conv = await ensureOrderConversation({ orderId });
    await appendChatMessage({ conversationId: conv.conversationId, senderType: 'customer', senderId: userId, senderName: 'Asha', body: 'Order bot tap', metadata: { kind: 'order_action' } });
    await drain();
    expect(sent).toEqual([]);
    await appendChatMessage({ conversationId: conv.conversationId, senderType: 'customer', senderId: userId, senderName: 'Asha', body: 'Can I collect at 6?' });
    await drain();
    expect(sent.map((m) => m.to).sort()).toEqual([PHONE_IDLE, PHONE_NO_ORDERS, PHONE_STATION].sort());
    expect(byToken(PHONE_IDLE)[0]).toMatchObject({
      title: 'Asha',
      body: `Order ${orderId}: Can I collect at 6?`,
      data: { url: '/messages', kind: 'chat_message', conversationId: conv.conversationId, orderId },
    });
  });
});

describe('partner phones', () => {
  it('new-order push respects a stale station heartbeat (older than 3 minutes)', async () => {
    await PartnerDevice.updateOne({ deviceId: 'dev_station' }, { $set: { stationSeenAt: new Date(Date.now() - STATION_FRESH_MS - 1000) } });
    const orderId = await order();
    await createJobForOrder(orderId);
    await drain();
    expect(kinds(PHONE_STATION)).toEqual(['new_order']);
  });

  it('the job API records the station heartbeat (throttled)', async () => {
    await PartnerDevice.updateOne({ deviceId: 'dev_idle' }, { $unset: { stationSeenAt: '' } });
    const ctx = await partnerContext(new Request('http://x/api/partner/v1/jobs', { headers: { authorization: 'Bearer x' } }));
    expect(ctx).toEqual({ partnerId, deviceId: 'dev_station' });
    await drain();
    const before = (await PartnerDevice.findOne({ deviceId: 'dev_station' }).lean())!.stationSeenAt!;
    expect(Date.now() - before.getTime()).toBeLessThan(5000);
    await markStationSeen('dev_idle');
    const first = (await PartnerDevice.findOne({ deviceId: 'dev_idle' }).lean())!.stationSeenAt!;
    await markStationSeen('dev_idle', new Date(first.getTime() + 10_000));
    expect((await PartnerDevice.findOne({ deviceId: 'dev_idle' }).lean())!.stationSeenAt).toEqual(first);
  });

  it('a phone set to another shop does not hear about this shop’s orders', async () => {
    const other = String((await Shop.create({ partnerId, name: 'South Gate', code: `S${++seq}Y` }))._id);
    await PartnerDevice.updateOne({ deviceId: 'dev_idle' }, { $set: { shopId: other } });
    const orderId = await order();
    await createJobForOrder(orderId);
    await drain();
    expect(byToken(PHONE_IDLE)).toEqual([]);
    expect(kinds(PHONE_NO_CHAT)).toEqual(['new_order']);
  });

  it('job failing 3 times: one attention push to every phone, again after a retry', async () => {
    const orderId = await order();
    const job = await createJobForOrder(orderId);
    await drain();
    sent.length = 0;
    const device = { partnerId, deviceId: 'dev_station' };
    const failTimes = async (n: number) => {
      for (let i = 0; i < n; i++) {
        await claimJob(device, job.jobId);
        await reportJob(job.jobId, device, 'failed', 'Paper jam');
      }
    };
    await failTimes(MAX_PRINT_FAILURES);
    await drain();
    expect(sent.map((m) => m.to).sort()).toEqual([PHONE_IDLE, PHONE_NO_CHAT, PHONE_NO_ORDERS, PHONE_STATION].sort());
    expect(byToken(PHONE_IDLE)[0]).toMatchObject({ title: 'Print job needs attention', data: { url: '/', kind: 'job_attention', orderId } });
    await failTimes(1); // 4th failure: no repeat
    await drain();
    expect(byToken(PHONE_IDLE)).toHaveLength(1);
    await resendJob(orderId, { type: 'partner', id: partnerId }, { mode: 'retry' });
    await failTimes(MAX_PRINT_FAILURES);
    await drain();
    expect(byToken(PHONE_IDLE)).toHaveLength(2);
  });

  it('a COD order waiting for approval goes to idle phones that want new orders, once', async () => {
    const orderId = await order({ paymentMethod: 'cod', paymentStatus: 'cod_pending', status: 'pending_cod_approval', paidAt: undefined, paymentRef: undefined });
    expect(await notifyPartnerCodRequest(orderId)).toBe('sent');
    expect(await notifyPartnerCodRequest(orderId)).toBe('duplicate');
    expect(sent.map((m) => m.to).sort()).toEqual([PHONE_IDLE, PHONE_NO_CHAT].sort());
    expect(byToken(PHONE_IDLE)[0]).toMatchObject({
      title: 'New Cash on Pickup order',
      body: `Order ${orderId} at North Gate Prints needs your approval before printing.`,
      priority: 'high',
      data: { url: '/orders', kind: 'cod_request', orderId },
    });
  });

  it('no partner tokens: no request to Expo', async () => {
    await PartnerDevice.updateMany({}, { $unset: { expoPushToken: '' } });
    await CustomerDevice.updateMany({}, { $unset: { expoPushToken: '' } });
    const orderId = await order();
    await createJobForOrder(orderId);
    await drain();
    expect(fetch).not.toHaveBeenCalled();
  });
});
