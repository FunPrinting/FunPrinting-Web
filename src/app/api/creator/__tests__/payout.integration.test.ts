import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** GET/POST /api/creator/payout with Razorpay's HTTP API (v2/accounts) faked through fetch. */
const caller = vi.hoisted(() => ({ user: null as null | { id: string; email: string; role: string } }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/authz', async (orig) => {
  const actual = await orig<typeof import('@/lib/authz')>();
  const { NextResponse } = await import('next/server');
  return { ...actual, requireUser: vi.fn(async () => caller.user ?? NextResponse.json({ error: 'Authentication required' }, { status: 401 })) };
});
vi.mock('@/lib/ratelimit', () => ({ checkRateLimit: vi.fn(async () => null), creatorPayoutRateLimit: {} }));

import { GET, POST } from '@/app/api/creator/payout/route';
import User from '@/models/User';
import Partner from '@/models/Partner';

let mongo: MongoMemoryServer;
type Call = { url: string; method: string; body: any };
let calls: Call[] = [];
let reply: (call: Call) => { status: number; body: unknown } = () => ({ status: 200, body: { id: 'acc_CREATOR0000001', settlement_accounts: [{ id: 'sa_1', status: 'active', is_default: true }] } });

const post = (body: unknown) => POST(new NextRequest('http://localhost/api/creator/payout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
const get = () => GET(new NextRequest('http://localhost/api/creator/payout'));
const bank = { method: 'bank_account', accountNumber: '50100123456789', confirmAccountNumber: '50100123456789', ifsc: 'hdfc0001234', beneficiaryName: 'Ravi Kumar' };

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('creator-payout');
  process.env.LOG_LEVEL = 'silent';
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  vi.stubEnv('RAZORPAY_KEY_ID', 'rzp_test_x');
  vi.stubEnv('RAZORPAY_KEY_SECRET', 'secret');
  calls = [];
  reply = () => ({ status: 200, body: { id: 'acc_CREATOR0000001', settlement_accounts: [{ id: 'sa_1', status: 'active', is_default: true }] } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const call = { url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      const r = reply(call);
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
    })
  );
  const { insertedId } = await User.collection.insertOne({ name: 'Ravi Kumar', email: 'creator@example.com', role: 'customer', phone: '+91 98765 43210' });
  caller.user = { id: String(insertedId), email: 'creator@example.com', role: 'customer' };
});

describe('/api/creator/payout', () => {
  it('requires sign-in', async () => {
    caller.user = null;
    expect((await get()).status).toBe(401);
    expect((await post(bank)).status).toBe(401);
  });

  it('saves a bank account masked (never the full number) on User.creatorPayout', async () => {
    const res = await post(bank);
    expect(res.status).toBe(200);
    const { payout } = await res.json();
    expect(payout).toMatchObject({ method: 'bank_account', display: 'HDFC0001234 •••• 6789', beneficiaryName: 'Ravi Kumar', status: 'active' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: 'https://api.razorpay.com/v2/accounts', method: 'POST' });
    expect(calls[0].body).toMatchObject({ type: 'route', reference_id: `creator_${caller.user!.id}`, email: 'creator@example.com', phone: '9876543210' });
    const stored = await User.collection.findOne({ email: 'creator@example.com' });
    expect(stored!.creatorPayout).toMatchObject({ linkedAccountId: 'acc_CREATOR0000001', display: 'HDFC0001234 •••• 6789' });
    expect(JSON.stringify(stored)).not.toContain('50100123456789');
    expect((await (await get()).json()).payout).toEqual(payout);
  });

  it('a second save updates the same linked account', async () => {
    await post(bank);
    const res = await post({ method: 'upi', vpa: 'ravi@okaxis', beneficiaryName: 'Ravi Kumar' });
    expect(res.status).toBe(200);
    expect(calls[1]).toMatchObject({ url: 'https://api.razorpay.com/v2/accounts/acc_CREATOR0000001', method: 'PATCH' });
    expect((await res.json()).payout).toMatchObject({ method: 'upi', display: 'ra••••@okaxis' });
  });

  it('same validation errors as the shop endpoint', async () => {
    const res = await post({ ...bank, confirmAccountNumber: '50100123456780' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'invalid_payout', field: 'confirmAccountNumber' });
    expect(calls).toHaveLength(0);
  });

  it('asks for a phone number when the account has none, and saves it', async () => {
    await User.collection.updateOne({ email: 'creator@example.com' }, { $unset: { phone: '' } });
    expect((await (await get()).json()).hasPhone).toBe(false);
    let res = await post(bank);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'invalid_payout', field: 'phone' });
    res = await post({ ...bank, phone: '12345' });
    expect(await res.json()).toMatchObject({ field: 'phone' });
    res = await post({ ...bank, phone: '98765 43210' });
    expect(res.status).toBe(200);
    expect((await User.collection.findOne({ email: 'creator@example.com' }))!.phone).toBe('9876543210');
  });

  it('maps Razorpay answers like the shop endpoint: 422 rejected, 503 unavailable', async () => {
    reply = () => ({ status: 400, body: { error: { description: 'Beneficiary name does not match' } } });
    let res = await post(bank);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: 'payout_rejected', error: 'Beneficiary name does not match' });
    reply = () => ({ status: 401, body: {} });
    res = await post(bank);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'payouts_unavailable' });
  });

  it('never takes over a shop linked account that Razorpay reports as a conflict', async () => {
    await Partner.collection.insertOne({ userId: 'u', businessName: 'Shop', razorpayAccountId: 'acc_SHOP000000001' });
    reply = (call) => (call.method === 'POST' ? { status: 409, body: { error: { description: 'Account acc_SHOP000000001 already exists for this email' } } } : { status: 200, body: { id: 'acc_SHOP000000001' } });
    const res = await post(bank);
    expect(res.status).toBe(503);
    expect(calls.map((c) => c.method)).toEqual(['POST']);
    expect((await User.collection.findOne({ email: 'creator@example.com' }))!.creatorPayout).toBeUndefined();
  });
});
