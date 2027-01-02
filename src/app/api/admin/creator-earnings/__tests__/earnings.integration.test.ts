import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  session: null as null | { user: { id?: string; email: string; role?: string } },
  payouts: [] as Array<{ earningId: string; amount: number }>,
  payoutDelayMs: 0,
}));
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => mocks.session) }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
// RazorpayX HTTP is never called: record each payout instead
vi.mock('@/lib/razorpayPayouts', () => ({
  processCreatorPayout: vi.fn(async (earning: { _id: string; amount: number }) => {
    await new Promise((r) => setTimeout(r, mocks.payoutDelayMs));
    mocks.payouts.push({ earningId: earning._id, amount: earning.amount });
    return { success: true, payoutId: `pout_${mocks.payouts.length}` };
  }),
}));

import CreatorEarning from '@/models/CreatorEarning';
import User from '@/models/User';
import { POST as processRoute } from '@/app/api/admin/creator-earnings/process/route';
import { GET as adminList } from '@/app/api/admin/creator-earnings/route';
import { GET as creatorEarnings } from '@/app/api/templates/[id]/earnings/route';

let mongo: MongoMemoryServer;
let creatorId: mongoose.Types.ObjectId;
const admin = { user: { email: 'admin@example.com', role: 'admin' } };

const post = (body: unknown) =>
  processRoute(new NextRequest('http://localhost/api/admin/creator-earnings/process', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));

async function earning(over: Record<string, unknown> = {}) {
  return CreatorEarning.create({ creatorUserId: creatorId, templateId: 'tpl1', orderId: `template_TPL_${Math.random().toString(36).slice(2)}`, amount: 39.2, platformShareAmount: 9.8, status: 'pending', ...over });
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('earnings');
  process.env.LOG_LEVEL = 'silent';
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
  await CreatorEarning.init();
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  mocks.session = admin;
  mocks.payouts.length = 0;
  mocks.payoutDelayMs = 0;
  vi.stubEnv('RAZORPAYX_ACCOUNT_NUMBER', '2323230000000000');
  const { insertedId } = await User.collection.insertOne({ name: 'Creator', email: 'creator@example.com', role: 'customer', upiId: 'creator@upi' });
  creatorId = insertedId;
});

describe('admin payout processing', () => {
  it('requires an admin', async () => {
    const e = await earning();
    mocks.session = { user: { email: 'creator@example.com', role: 'customer' } };
    expect((await post({ earningId: String(e._id) })).status).toBe(403);
    mocks.session = null;
    expect((await post({ earningId: String(e._id) })).status).toBe(401);
    expect(mocks.payouts).toHaveLength(0);
  });

  it('two simultaneous "process" clicks pay the creator once', async () => {
    const e = await earning();
    mocks.payoutDelayMs = 30;
    await Promise.all([post({ earningId: String(e._id) }), post({ earningId: String(e._id) })]);
    expect(mocks.payouts).toHaveLength(1);
    expect((await CreatorEarning.findById(e._id).lean<{ status: string }>())!.status).toBe('paid');
  });

  it('two simultaneous batch runs pay each earning once', async () => {
    await earning();
    await earning();
    mocks.payoutDelayMs = 30;
    await Promise.all([post({ batchProcess: true }), post({ batchProcess: true })]);
    expect(mocks.payouts).toHaveLength(2);
  });

  it('never pays out an earning cancelled by a refund', async () => {
    const e = await earning({ status: 'cancelled', notes: 'Refunded (rfnd_1)' });
    const res = await post({ earningId: String(e._id) });
    expect(res.status).toBe(400);
    expect(mocks.payouts).toHaveLength(0);
    expect((await CreatorEarning.findById(e._id).lean<{ status: string }>())!.status).toBe('cancelled');
  });

  it('"mark as paid" only applies to an earning still owed (not cancelled or already paid)', async () => {
    const cancelled = await earning({ status: 'cancelled' });
    expect((await post({ earningId: String(cancelled._id), markAsPaid: true })).status).toBe(400);
    expect((await CreatorEarning.findById(cancelled._id).lean<{ status: string }>())!.status).toBe('cancelled');

    const paid = await earning({ status: 'paid', notes: 'Manual payout - Transaction ID: UTR111' });
    expect((await post({ earningId: String(paid._id), markAsPaid: true, transactionId: 'UTR222' })).status).toBe(400);
    expect((await CreatorEarning.findById(paid._id).lean<{ notes: string }>())!.notes).toContain('UTR111');

    const owed = await earning();
    expect((await post({ earningId: String(owed._id), markAsPaid: true, transactionId: 'UTR333' })).status).toBe(200);
    expect(await CreatorEarning.findById(owed._id).lean()).toMatchObject({ status: 'paid', notes: expect.stringContaining('UTR333') });
  });

  it('without RazorpayX, processing does not mark an unpaid earning as paid', async () => {
    vi.stubEnv('RAZORPAYX_ACCOUNT_NUMBER', '');
    const e = await earning();
    const res = await post({ earningId: String(e._id) });
    expect(res.status).not.toBe(200);
    expect((await CreatorEarning.findById(e._id).lean<{ status: string }>())!.status).toBe('pending');
  });
});

describe('earning totals', () => {
  it('admin and creator totals leave out earnings cancelled by a refund', async () => {
    await earning({ amount: 40, platformShareAmount: 10 });
    await earning({ amount: 80, platformShareAmount: 20, status: 'cancelled' });
    const adminData = await (await adminList(new NextRequest('http://localhost/api/admin/creator-earnings'))).json();
    expect(adminData.summary).toMatchObject({ totalEarnings: 40, platformEarnings: 10, totalCount: 1 });

    mocks.session = { user: { email: 'creator@example.com', role: 'customer' } };
    const mine = await (await creatorEarnings(new NextRequest('http://localhost/api/templates/tpl1/earnings'), { params: Promise.resolve({ id: 'tpl1' }) })).json();
    expect(mine.summary).toMatchObject({ totalEarnings: 40, totalCount: 1 });
  });

  it('a creator only sees their own earnings for a template', async () => {
    await earning();
    await User.collection.insertOne({ name: 'Other', email: 'other@example.com', role: 'customer' });
    mocks.session = { user: { email: 'other@example.com', role: 'customer' } };
    const res = await creatorEarnings(new NextRequest('http://localhost/api/templates/tpl1/earnings'), { params: Promise.resolve({ id: 'tpl1' }) });
    expect((await res.json()).earnings).toHaveLength(0);
  });
});
