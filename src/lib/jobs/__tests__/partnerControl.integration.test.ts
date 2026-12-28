import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// --- mocks (same style as jobs.integration.test.ts) ------------------------------
vi.mock('@/lib/wssClient', () => ({ notifyPartnerJobs: vi.fn(async () => ({ ok: true, delivered: 1 })) }));
const mail = vi.hoisted(() => ({ refunds: [] as any[], invoices: [] as string[] }));
vi.mock('@/lib/jobs/emails', () => ({
  sendShopDelayEmail: vi.fn(async () => true),
  sendRefundEmail: vi.fn(async (o: any) => { mail.refunds.push(o); return true; }),
}));
vi.mock('@/lib/invoiceEmail', () => ({ sendInvoiceEmail: vi.fn(async (o: any) => { mail.invoices.push(o.orderId); return true; }) }));
const money = vi.hoisted(() => ({ refunds: [] as any[], released: [] as string[] }));
vi.mock('@/lib/payments/refunds', () => ({
  requestRefund: vi.fn(async (ref: string, opts: any) => { money.refunds.push({ ref, ...opts }); return `rfnd_${money.refunds.length}`; }),
  releasePartnerTransfer: vi.fn(async (ref: string) => { money.released.push(ref); return 'released'; }),
}));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
const auth = vi.hoisted(() => ({ partnerId: '', deviceId: undefined as string | undefined }));
vi.mock('@/lib/authz', () => ({
  resolvePartnerRequest: vi.fn(async () => ({ partner: { _id: auth.partnerId }, userId: 'u', deviceId: auth.deviceId })),
  requireAdmin: vi.fn(async () => ({ id: 'admin-user', email: 'owner@funprinting.store', role: 'admin' })),
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => undefined }));

import { NextRequest } from 'next/server';
import { claimJob, createJobForOrder, reportJob, syncJobFromOrderStatus } from '@/lib/jobs/service';
import PrintJob from '@/models/PrintJob';
import Order from '@/models/Order';
import Partner from '@/models/Partner';
import Payment from '@/models/Payment';
import { POST as partnerJobPOST } from '@/app/api/partner/v1/jobs/[jobId]/route';
import { POST as adminJobPOST } from '@/app/api/admin/orders/[id]/job/route';
import { PATCH as adminOrderPATCH } from '@/app/api/admin/orders/[id]/route';

let mongo: MongoMemoryServer;
let shop = '';
let otherShop = '';
let seq = 0;

async function paidOrder(partnerId: string, over: Record<string, unknown> = {}) {
  const order = await new Order({
    customerInfo: { name: 'Buyer', phone: '9876543210', email: 'buyer@example.com' },
    orderType: 'file',
    fileURL: 'https://f/a.pdf',
    fileURLs: ['https://f/a.pdf'],
    originalFileNames: ['a.pdf'],
    printingOptions: { pageSize: 'A4', color: 'bw', sided: 'single', copies: 1, pageCount: 1 },
    deliveryOption: { type: 'pickup', partnerId },
    partnerId,
    amount: 50,
    paymentStatus: 'completed',
    status: 'paid',
    orderStatus: 'pending',
    paymentRef: `PREF${++seq}`,
    paidAt: new Date(),
    ...over,
  }).save();
  return order.orderId as string;
}

const jobOf = (orderId: string) => PrintJob.findOne({ orderId }).lean<any>();
const orderOf = (orderId: string) => Order.findOne({ orderId }).lean<any>();
const device = () => ({ partnerId: shop, deviceId: 'desk-0001' });

/** Calls the partner job route as `partnerId` (web dashboard session: no device). */
async function partnerAction(jobId: string, body: Record<string, unknown>, partnerId = shop) {
  auth.partnerId = partnerId;
  const req = new NextRequest(`http://x/api/partner/v1/jobs/${jobId}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  const res = await partnerJobPOST(req, { params: Promise.resolve({ jobId }) });
  return { status: res.status, body: await res.json() };
}

async function printedJob(over: Record<string, unknown> = {}) {
  const orderId = await paidOrder(shop, over);
  const { jobId } = await createJobForOrder(orderId);
  await claimJob(device(), jobId);
  await reportJob(jobId, device(), 'printed');
  return { orderId, jobId };
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('partner-control');
  process.env.LOG_LEVEL = 'silent';
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
  await Promise.all([PrintJob.init(), Order.init()]);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  mail.refunds.length = 0; mail.invoices.length = 0;
  money.refunds.length = 0; money.released.length = 0;
  auth.deviceId = undefined;
  shop = String((await Partner.create({ userId: 'a', businessName: 'Shop', isActive: true, acceptanceMode: 'auto', location: { type: 'Point', coordinates: [77, 28] } }))._id);
  otherShop = String((await Partner.create({ userId: 'b', businessName: 'Other', isActive: true, acceptanceMode: 'auto', location: { type: 'Point', coordinates: [77, 28] } }))._id);
});

describe('ownership', () => {
  it('a partner cannot retry, reprint, cancel or dismiss another partner’s job (404)', async () => {
    const orderId = await paidOrder(shop);
    const { jobId } = await createJobForOrder(orderId);
    for (const body of [{ action: 'retry' }, { action: 'reprint' }, { action: 'cancel', reason: 'not mine' }, { action: 'dismiss_attention' }]) {
      const r = await partnerAction(jobId, body, otherShop);
      expect(r.status).toBe(404);
    }
    const job = await jobOf(orderId);
    expect(job.status).toBe('queued');
    expect(job.history.map((h: any) => h.type)).toEqual(['created']);
    expect(money.refunds).toHaveLength(0);
  });
});

describe('retry', () => {
  it('a failed job goes back to the queue, flag and claim cleared, actor recorded', async () => {
    const orderId = await paidOrder(shop);
    const { jobId } = await createJobForOrder(orderId);
    for (let i = 0; i < 3; i++) {
      await claimJob(device(), jobId);
      await reportJob(jobId, device(), 'failed', 'Paper jam');
    }
    expect(await jobOf(orderId)).toMatchObject({ status: 'failed', failureCount: 3, needsAttention: expect.stringMatching(/3 times/) });

    const list = await (await import('@/lib/jobs/service')).listPartnerJobs(shop, 'active');
    const { publicJob } = await import('@/lib/jobs/http');
    expect(publicJob(list[0])).toMatchObject({ lastError: 'Paper jam', failureCount: 3, needsAttention: expect.stringMatching(/3 times/) });
    expect(list[0]).not.toHaveProperty('history');
    expect(list[0]).not.toHaveProperty('customerChoice');

    const r = await partnerAction(jobId, { action: 'retry' });
    expect(r.status).toBe(200);
    expect(r.body.job).toMatchObject({ status: 'queued', failureCount: 0 });
    expect(r.body.job.needsAttention).toBeUndefined();
    const job = await jobOf(orderId);
    expect(job.claim).toBeUndefined();
    expect(job.history.at(-1)).toMatchObject({ type: 'retried', actor: `partner:${shop}` });

    // Earlier failures no longer count towards the flag
    await claimJob(device(), jobId);
    await reportJob(jobId, device(), 'failed', 'Paper jam');
    expect((await jobOf(orderId)).needsAttention).toBeUndefined();
  });

  it('a job stuck on a device whose lease ran out can be retried; a live one cannot', async () => {
    const orderId = await paidOrder(shop);
    const { jobId } = await createJobForOrder(orderId);
    await claimJob(device(), jobId);
    await reportJob(jobId, device(), 'printing');
    expect((await partnerAction(jobId, { action: 'retry' })).status).toBe(409);
    await PrintJob.updateOne({ jobId }, { $set: { 'claim.leaseUntil': new Date(Date.now() - 1000), needsAttention: 'No "printed" report' } });
    const r = await partnerAction(jobId, { action: 'retry' });
    expect(r.status).toBe(200);
    expect(r.body.job.status).toBe('queued');
  });

  it('a printed job is not retried (use reprint)', async () => {
    const { jobId } = await printedJob();
    expect((await partnerAction(jobId, { action: 'retry' })).status).toBe(409);
  });
});

describe('reprint', () => {
  it('re-queues a printed job, counts it, and never releases the payout or sends an invoice again', async () => {
    const { orderId, jobId } = await printedJob();
    expect(money.released).toHaveLength(1);

    for (let n = 1; n <= 2; n++) {
      const r = await partnerAction(jobId, { action: 'reprint', reason: 'Toner streaks' });
      expect(r.status).toBe(200);
      expect(r.body.job).toMatchObject({ status: 'queued', reprintCount: n });
      await claimJob(device(), jobId);
      await reportJob(jobId, device(), 'printed');
      expect((await jobOf(orderId)).status).toBe('printed');
    }
    // A shop marking the order printed from its order list mid-reprint does not release either
    await partnerAction(jobId, { action: 'reprint' });
    await syncJobFromOrderStatus(orderId, 'ready_for_pickup', `partner:${shop}`);

    expect(money.released).toHaveLength(1);
    expect(mail.invoices).toHaveLength(0);
    const job = await jobOf(orderId);
    expect(job.reprintCount).toBe(3);
    expect(job.history.filter((h: any) => h.type === 'reprinted').map((h: any) => h.actor)).toEqual(Array(3).fill(`partner:${shop}`));
    expect(job.history.find((h: any) => h.type === 'reprinted').detail).toMatch(/Toner streaks/);
    expect(job.status).toBe('printed');
  });

  it('refused when the payment was refunded or the order cancelled', async () => {
    const a = await printedJob();
    await Payment.collection.insertOne({ referenceId: (await orderOf(a.orderId)).paymentRef, status: 'refunded' });
    expect((await partnerAction(a.jobId, { action: 'reprint' })).status).toBe(409);

    const b = await printedJob();
    await Order.updateOne({ orderId: b.orderId }, { $set: { status: 'cancelled' } });
    expect((await partnerAction(b.jobId, { action: 'reprint' })).status).toBe(409);
    expect((await jobOf(b.orderId)).status).toBe('printed');
  });

  it('only for printed jobs', async () => {
    const orderId = await paidOrder(shop);
    const { jobId } = await createJobForOrder(orderId);
    expect((await partnerAction(jobId, { action: 'reprint' })).status).toBe(409);
  });
});

describe('cancel', () => {
  it('requires a reason', async () => {
    const orderId = await paidOrder(shop);
    const { jobId } = await createJobForOrder(orderId);
    const r = await partnerAction(jobId, { action: 'cancel' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/reason/);
  });

  it('before printing: cancels and refunds an online order, recorded as the shop', async () => {
    const orderId = await paidOrder(shop);
    const { jobId } = await createJobForOrder(orderId);
    await claimJob(device(), jobId); // even while its own device holds it
    const r = await partnerAction(jobId, { action: 'cancel', reason: 'Printer broken' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ success: true, cancelled: true, refundId: 'rfnd_1', job: { status: 'cancelled' } });
    expect(money.refunds).toEqual([expect.objectContaining({ ref: (await orderOf(orderId)).paymentRef, actor: `partner:${shop}`, reason: expect.stringMatching(/Printer broken/) })]);
    expect(mail.refunds).toHaveLength(1);
    expect((await orderOf(orderId)).status).toBe('cancelled');
    expect((await jobOf(orderId)).history.at(-1)).toMatchObject({ type: 'cancelled_by_shop', actor: `partner:${shop}` });
    // Not twice
    expect((await partnerAction(jobId, { action: 'cancel', reason: 'again' })).status).toBe(409);
    expect(money.refunds).toHaveLength(1);
  });

  it('a COD order is just cancelled, no refund', async () => {
    const orderId = await paidOrder(shop, { paymentMethod: 'cod', paymentStatus: 'cod_pending', status: 'processing', orderStatus: 'processing', paymentRef: undefined });
    const { jobId } = await createJobForOrder(orderId);
    const r = await partnerAction(jobId, { action: 'cancel', reason: 'Customer asked' });
    expect(r.status).toBe(200);
    expect(r.body.refundId).toBeUndefined();
    expect(money.refunds).toHaveLength(0);
    expect((await jobOf(orderId)).status).toBe('cancelled');
  });

  it('after printing it is refused, including during a reprint', async () => {
    const { orderId, jobId } = await printedJob();
    expect((await partnerAction(jobId, { action: 'cancel', reason: 'Too late' })).status).toBe(409);
    await partnerAction(jobId, { action: 'reprint' });
    expect((await partnerAction(jobId, { action: 'cancel', reason: 'Too late' })).status).toBe(409);
    expect(money.refunds).toHaveLength(0);
    expect((await orderOf(orderId)).status).toBe('printed');
  });
});

describe('dismiss attention', () => {
  it('clears the flag and logs who did it, with the device when sent from an app', async () => {
    const orderId = await paidOrder(shop);
    const { jobId } = await createJobForOrder(orderId);
    await PrintJob.updateOne({ jobId }, { $set: { needsAttention: 'Failed 3 times' } });
    auth.deviceId = 'desk-0001';
    const r = await partnerAction(jobId, { action: 'dismiss_attention' });
    expect(r.status).toBe(200);
    expect(r.body.job.needsAttention).toBeUndefined();
    expect((await jobOf(orderId)).history.at(-1)).toMatchObject({ type: 'attention_dismissed', actor: `partner:${shop}`, detail: expect.stringMatching(/via device:desk-0001/) });
  });
});

describe('admin emergency override', () => {
  const adminReq = (url: string, method: string, body: unknown) =>
    new NextRequest(url, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

  it('resend without overrideReason is 400; with one it is logged in the job history', async () => {
    const orderId = await paidOrder(shop);
    await createJobForOrder(orderId);
    const params = { params: Promise.resolve({ id: orderId }) };
    expect((await adminJobPOST(adminReq('http://x', 'POST', { action: 'resend' }), params)).status).toBe(400);
    expect((await adminJobPOST(adminReq('http://x', 'POST', { action: 'resend', overrideReason: '   ' }), { params: Promise.resolve({ id: orderId }) })).status).toBe(400);
    const ok = await adminJobPOST(adminReq('http://x', 'POST', { action: 'resend', overrideReason: 'Shop phoned, app broken' }), { params: Promise.resolve({ id: orderId }) });
    expect(ok.status).toBe(200);
    expect((await jobOf(orderId)).history.at(-1)).toMatchObject({ type: 'resent', actor: 'admin:owner@funprinting.store', detail: expect.stringMatching(/override: Shop phoned, app broken/) });
  });

  it('status PATCH without overrideReason is 400 and changes nothing; with one it is logged', async () => {
    const orderId = await paidOrder(shop);
    await createJobForOrder(orderId);
    const bad = await adminOrderPATCH(adminReq('http://x', 'PATCH', { status: 'printing' }), { params: Promise.resolve({ id: orderId }) });
    expect(bad.status).toBe(400);
    expect((await orderOf(orderId)).status).toBe('paid');
    const ok = await adminOrderPATCH(adminReq('http://x', 'PATCH', { status: 'printing', overrideReason: 'Shop confirmed by phone' }), { params: Promise.resolve({ id: orderId }) });
    expect(ok.status).toBe(200);
    expect((await orderOf(orderId)).status).toBe('printing');
    expect((await jobOf(orderId)).history.at(-1)).toMatchObject({ type: 'admin_override', actor: 'admin:owner@funprinting.store', detail: expect.stringMatching(/paid → printing: Shop confirmed by phone/) });
  });

  it('admin cancel and refund still works without an override reason (money stays with the admin)', async () => {
    const orderId = await paidOrder(shop);
    await createJobForOrder(orderId);
    const r = await adminJobPOST(adminReq('http://x', 'POST', { action: 'cancel', reason: 'Customer request' }), { params: Promise.resolve({ id: orderId }) });
    expect(r.status).toBe(200);
    expect(money.refunds).toHaveLength(1);
  });
});
