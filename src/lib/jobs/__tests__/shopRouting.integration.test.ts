import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// A job prints only at the shop it was ordered from (claimJob / deviceShopFilter).

vi.mock('@/lib/wssClient', () => ({ notifyPartnerJobs: vi.fn(async () => ({ ok: true, delivered: 1 })) }));
vi.mock('@/lib/jobs/emails', () => ({ sendShopDelayEmail: vi.fn(async () => true), sendRefundEmail: vi.fn(async () => true) }));
vi.mock('@/lib/payments/refunds', () => ({ requestRefund: vi.fn(async () => 'rfnd_1'), releasePartnerTransfer: vi.fn(async () => 'released') }));

import { claimJob, createJobForOrder, listPartnerJobs } from '@/lib/jobs/service';
import { publicJob } from '@/lib/jobs/http';
import PrintJob from '@/models/PrintJob';
import Order from '@/models/Order';
import Partner from '@/models/Partner';
import PartnerDevice from '@/models/PartnerDevice';
import Shop, { createShopWithCode } from '@/models/Shop';

let mongo: MongoMemoryServer;
let partnerId = '';
let seq = 0;

async function paidOrder(over: Record<string, unknown> = {}) {
  const order = await new Order({
    customerInfo: { name: 'Buyer', phone: '9876543210', email: 'buyer@example.com' },
    orderType: 'file',
    fileURL: 'https://f/a.pdf',
    fileURLs: ['https://f/a.pdf'],
    originalFileNames: ['a.pdf'],
    printingOptions: { pageSize: 'A4', color: 'bw', sided: 'single', copies: 1, pageCount: 1, fileOptions: [{ pageSize: 'A4', color: 'bw', sided: 'single', copies: 1 }] },
    deliveryOption: { type: 'pickup', partnerId },
    partnerId,
    amount: 10,
    paymentStatus: 'completed',
    status: 'paid',
    orderStatus: 'pending',
    paymentRef: `REF${++seq}`,
    paidAt: new Date(),
    ...over,
  }).save();
  return (await createJobForOrder(order.orderId)).jobId;
}

async function device(deviceId: string, shopId?: string) {
  await PartnerDevice.create({
    deviceId,
    partnerId,
    userId: 'u',
    name: deviceId,
    platform: 'desktop',
    refreshTokenHash: `h-${deviceId}`,
    refreshExpiresAt: new Date(Date.now() + 86_400_000),
    lastSeenAt: new Date(),
    ...(shopId ? { shopId } : {}),
  });
  return { partnerId, deviceId };
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('shoprouting');
  process.env.LOG_LEVEL = 'silent';
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
  await Promise.all([PrintJob.init(), Order.init(), Shop.init()]);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  partnerId = String((await Partner.create({ userId: 'p', businessName: 'Two Shops', isActive: true, acceptanceMode: 'auto', location: { type: 'Point', coordinates: [77, 28] } }))._id);
});

describe('jobs carry the shop', () => {
  it('createJobForOrder copies the order’s shopId; job lists show shopId and shopName', async () => {
    const a = await createShopWithCode({ partnerId, name: 'Shop A' });
    const jobId = await paidOrder({ shopId: String(a._id), deliveryOption: { type: 'pickup', partnerId, shopId: String(a._id) } });
    expect((await PrintJob.findOne({ jobId }).lean())!.shopId).toBe(String(a._id));
    const [listed] = await listPartnerJobs(partnerId, 'active');
    expect(publicJob(listed)).toMatchObject({ jobId, shopId: String(a._id), shopName: 'Shop A' });
  });
  it('older jobs have shopId and shopName null', async () => {
    const jobId = await paidOrder();
    const [listed] = await listPartnerJobs(partnerId, 'active');
    expect(publicJob(listed)).toMatchObject({ jobId, shopId: null, shopName: null });
  });
});

describe('claiming by shop', () => {
  let shopA = '';
  let shopB = '';
  beforeEach(async () => {
    shopA = String((await createShopWithCode({ partnerId, name: 'A' }))._id);
    shopB = String((await createShopWithCode({ partnerId, name: 'B' }))._id);
  });
  const orderAt = (shopId: string) => paidOrder({ shopId, deliveryOption: { type: 'pickup', partnerId, shopId } });
  /** Claims the next job and marks it printed, so the next claim moves on (a device asking again gets its own claimed job back). */
  const next = async (actor: { partnerId: string; deviceId: string }) => {
    const job = await claimJob(actor);
    if (job) await PrintJob.updateOne({ jobId: job.jobId }, { $set: { status: 'printed' }, $unset: { claim: '' } });
    return job?.jobId ?? null;
  };

  it('a device at shop A cannot claim shop B’s job, by id or from the queue', async () => {
    const jobB = await orderAt(shopB);
    const atA = await device('device-at-a', shopA);
    await expect(claimJob(atA, jobB)).rejects.toThrow(/another of your shops/);
    expect(await claimJob(atA)).toBeNull();
    const atB = await device('device-at-b', shopB);
    expect((await claimJob(atB))?.jobId).toBe(jobB);
  });
  it('a device at shop A takes its own jobs and jobs without a shop, oldest first', async () => {
    const old = await paidOrder();
    await orderAt(shopB);
    const own = await orderAt(shopA);
    const atA = await device('device-at-a', shopA);
    expect(await next(atA)).toBe(old);
    expect(await next(atA)).toBe(own);
    expect(await next(atA)).toBeNull();
  });
  it('a device without a shop still prints old jobs, but not shop jobs while the partner has several shops', async () => {
    const old = await paidOrder();
    const jobA = await orderAt(shopA);
    const legacy = await device('legacy-device');
    await expect(claimJob(legacy, jobA)).rejects.toThrow(/another of your shops/);
    expect(await next(legacy)).toBe(old);
    expect(await next(legacy)).toBeNull();
  });
  it('a device without a shop prints everything while the partner has one active shop', async () => {
    await Shop.updateOne({ _id: shopB }, { isActive: false });
    const jobA = await orderAt(shopA);
    const legacy = await device('legacy-device');
    expect((await claimJob(legacy, jobA))?.jobId).toBe(jobA);
  });
  it('a legacy token device id that is not a registered device behaves like a device without a shop', async () => {
    const jobA = await orderAt(shopA);
    expect(await claimJob({ partnerId, deviceId: 'x-device-id-legacy' })).toBeNull();
    await Shop.updateOne({ _id: shopB }, { isActive: false });
    expect((await claimJob({ partnerId, deviceId: 'x-device-id-legacy' }))?.jobId).toBe(jobA);
  });
});
