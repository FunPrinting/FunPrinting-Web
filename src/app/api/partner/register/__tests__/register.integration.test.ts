import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeUpstashData } from '../../../../../../test/fakeUpstash';

const mocks = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string; name?: string } },
  sentMail: [] as Array<{ to: string; subject: string; html: string }>,
}));
vi.mock('@upstash/redis', async () => (await import('../../../../../../test/fakeUpstash')).fakeUpstashModule());
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => mocks.session) }));
vi.mock('@/lib/wssClient', () => ({ disconnectDevice: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/jobs/emails', () => ({ sendPartnerApplicationEmail: vi.fn(async () => undefined) }));
vi.mock('@/lib/mailer', () => ({
  isMailConfigured: () => true,
  getMailTransporter: () => ({ sendMail: vi.fn(async (m: { to: string; subject: string; html: string }) => void mocks.sentMail.push(m)) }),
}));
vi.mock('@/lib/ratelimit', () => ({
  checkRateLimit: vi.fn(async () => null),
  getClientIdentifier: () => '203.0.113.9',
  appSignInRateLimit: {},
  otpSendRateLimit: {},
  otpVerifyRateLimit: {},
  payoutRateLimit: {},
}));

import User from '@/models/User';
import Partner from '@/models/Partner';
import Shop from '@/models/Shop';
import { issueOnboardingToken } from '@/lib/partnerOnboarding/token';
import { POST as sendOtpRoute } from '@/app/api/auth/send-otp/route';
import { POST as verifyOtpRoute } from '@/app/api/mobile/auth/verify-otp/route';
import { POST as registerRoute } from '@/app/api/partner/register/route';
import { GET as getPayout, POST as postPayout } from '@/app/api/partner/payout/route';
import { refreshTokens } from '@/lib/partnerAuth/service';

let mongo: MongoMemoryServer;
let razorpay: ReturnType<typeof vi.fn<(url: unknown, init?: RequestInit) => Promise<Response>>>;

const req = (url: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${url}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function appSignIn(email: string) {
  await sendOtpRoute(req('/api/auth/send-otp', 'POST', { email, purpose: 'app_signin' }));
  const otp = /letter-spacing: 5px;">(\d{6})</.exec(mocks.sentMail.at(-1)!.html)![1];
  return verifyOtpRoute(req('/api/mobile/auth/verify-otp', 'POST', { email, otp, app: 'partner', platform: 'android', deviceName: 'Pixel' }));
}

const shopBody = {
  shopName: 'Ravi Prints',
  ownerName: 'Ravi Kumar',
  phone: '+91 98765 43210',
  address: { line1: 'Shop 4, Main Market', line2: 'Near Gate 2', city: 'Delhi', state: 'Delhi', pincode: '110001' },
  location: { lat: 28.6, lng: 77.2 },
};

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('register');
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});
beforeEach(async () => {
  vi.stubEnv('PARTNER_JWT_SECRET', 'p'.repeat(40));
  vi.stubEnv('NEXTAUTH_SECRET', 'n'.repeat(32));
  vi.stubEnv('OTP_PEPPER', 'o'.repeat(40));
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://fake-upstash.test');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token');
  vi.stubEnv('MIN_DESKTOP_APP_VERSION', '');
  vi.stubEnv('MIN_MOBILE_APP_VERSION', '');
  vi.stubEnv('RAZORPAY_KEY_ID', 'rzp_test_x');
  vi.stubEnv('RAZORPAY_KEY_SECRET', 'secret');
  fakeUpstashData().clear();
  mocks.session = null;
  mocks.sentMail = [];
  razorpay = vi.fn<(url: unknown, init?: RequestInit) => Promise<Response>>(async () => reply(200, { id: 'acc_ABCDEFGHIJKLMN', settlement_accounts: [{ id: 'sa_1', status: 'active' }] }));
  vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
    if (String(url).startsWith('https://api.razorpay.com/')) return razorpay(url, init);
    throw new Error(`unexpected fetch ${String(url)}`);
  }));
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
});

describe('partner onboarding in the app', () => {
  it('not_a_partner carries an onboarding token; register returns the same session as a sign-in; retry is idempotent', async () => {
    const signIn = await appSignIn('ravi@example.com');
    expect(signIn.status).toBe(403);
    const denied = await signIn.json();
    expect(denied).toEqual({
      success: false, code: 'not_a_partner', error: 'This account has no print shop yet.', applyUrl: '/partner',
      onboardingToken: expect.stringMatching(/^po1\./), email: 'ravi@example.com', name: expect.anything(), invites: [],
    });
    const auth = { authorization: `Bearer ${denied.onboardingToken}` };

    const bad = await registerRoute(req('/api/partner/register', 'POST', { ...shopBody, address: { ...shopBody.address, pincode: '12' } }, auth));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ success: false, code: 'invalid_request', field: 'address.pincode' });

    const res = await registerRoute(req('/api/partner/register', 'POST', shopBody, auth));
    expect(res.status).toBe(201);
    const { success, session } = await res.json();
    expect(success).toBe(true);
    const partner = await Partner.findOne({}).lean<Record<string, any>>();
    expect(partner).toMatchObject({ businessName: 'Ravi Prints', ownerName: 'Ravi Kumar', isActive: false, isOnline: false, pendingApproval: true, phoneNumbers: ['+919876543210'] });
    expect(partner!.address).toMatchObject({ street: 'Shop 4, Main Market, Near Gate 2', zipCode: '110001' });
    expect(partner!.location.coordinates).toEqual([77.2, 28.6]);
    expect(await Shop.countDocuments({ partnerId: String(partner!._id) })).toBe(1);

    // Exactly the verify-otp partner session shape
    const approvedUser = await User.create({ name: 'Old', email: 'old@example.com', provider: 'email', emailVerified: true });
    await Partner.create({ userId: String(approvedUser._id), businessName: 'Old Prints', isActive: true, location: { type: 'Point', coordinates: [77, 28] } });
    const normal = await (await appSignIn('old@example.com')).json();
    expect(Object.keys(session).sort()).toEqual(Object.keys(normal).sort());
    expect(session).toMatchObject({ success: true, app: 'partner', tokenType: 'Bearer', partnerId: String(partner!._id), partner_id: String(partner!._id), user: { email: 'ravi@example.com' } });

    // Pending shop: the session works for payouts and refreshes
    const refreshed = await refreshTokens(session.refreshToken);
    expect(refreshed.partnerId).toBe(String(partner!._id));

    const again = await registerRoute(req('/api/partner/register', 'POST', shopBody, auth));
    expect(again.status).toBe(200);
    expect((await again.json()).session.partnerId).toBe(String(partner!._id));
    expect(await Partner.countDocuments({ userId: String(partner!.userId) })).toBe(1);
  });

  it('expired / forged / missing tokens', async () => {
    const u = await User.create({ name: 'X', email: 'x@example.com', provider: 'email', emailVerified: true });
    const old = issueOnboardingToken({ id: String(u._id), email: 'x@example.com' }, 'android', Date.now() - 31 * 60_000).token;
    expect((await (await registerRoute(req('/api/partner/register', 'POST', shopBody, { authorization: `Bearer ${old}` }))).json()).code).toBe('onboarding_expired');
    const forged = await registerRoute(req('/api/partner/register', 'POST', shopBody, { authorization: 'Bearer po1.e30.abc' }));
    expect(forged.status).toBe(401);
    const other = await registerRoute(req('/api/partner/register', 'POST', shopBody, { authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.e30.x' }));
    expect(other.status).toBe(401);
    const none = await registerRoute(req('/api/partner/register', 'POST', shopBody));
    expect(none.status).toBe(401);
    expect(await Partner.countDocuments()).toBe(0);
  });

  it('location is optional', async () => {
    const u = await User.create({ name: 'NoPin', email: 'nopin@example.com', provider: 'email', emailVerified: true });
    const token = issueOnboardingToken({ id: String(u._id), email: 'nopin@example.com' }, 'ios').token;
    const noLocation = { ...shopBody, location: undefined };
    const res = await registerRoute(req('/api/partner/register', 'POST', noLocation, { authorization: `Bearer ${token}` }));
    expect(res.status).toBe(201);
    expect(await Shop.countDocuments()).toBe(1);
    // Later saves of the loaded document (profile edits) still work without a pin
    const doc = await Partner.findOne({ userId: String(u._id) });
    doc!.acceptanceMode = 'manual';
    await doc!.save();
    expect((await Partner.findById(doc!._id).lean<Record<string, any>>())!.acceptanceMode).toBe('manual');
  });

  it('website session: 201 then 409 already_partner', async () => {
    const u = await User.create({ name: 'Web', email: 'web@example.com', provider: 'email', emailVerified: true });
    mocks.session = { user: { id: String(u._id), email: 'web@example.com' } };
    const res = await registerRoute(req('/api/partner/register', 'POST', shopBody));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ success: true, session: null, partner: { businessName: 'Ravi Prints' } });
    const again = await registerRoute(req('/api/partner/register', 'POST', shopBody));
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: 'already_partner' });
  });
});

describe('/api/partner/payout', () => {
  let bearer: Record<string, string>;
  beforeEach(async () => {
    const denied = await (await appSignIn('shop@example.com')).json();
    const { session } = await (await registerRoute(req('/api/partner/register', 'POST', shopBody, { authorization: `Bearer ${denied.onboardingToken}` }))).json();
    bearer = { authorization: `Bearer ${session.accessToken}` };
  });

  it('UPI: creates the linked account, stores only the masked VPA, mirrors razorpayAccountId', async () => {
    expect(await (await getPayout(req('/api/partner/payout', 'GET', undefined, bearer))).json()).toEqual({ payout: null });
    const res = await postPayout(req('/api/partner/payout', 'POST', { method: 'upi', vpa: 'ravikumar@okaxis', beneficiaryName: 'Ravi Kumar' }, bearer));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ payout: { method: 'upi', display: 'ra••••@okaxis', beneficiaryName: 'Ravi Kumar', status: 'active', updatedAt: expect.any(String) } });
    const sent = JSON.parse(String((razorpay.mock.calls[0][1] as RequestInit).body));
    expect(sent).toMatchObject({ type: 'route', reference_id: expect.any(String), email: 'shop@example.com', phone: '9876543210', business_type: 'individual' });
    const p = await Partner.findOne({}).lean<Record<string, any>>();
    expect(p!.razorpayAccountId).toBe('acc_ABCDEFGHIJKLMN');
    expect(p!.payout).toMatchObject({ linkedAccountId: 'acc_ABCDEFGHIJKLMN', settlementAccountId: 'sa_1', status: 'active' });
    expect(JSON.stringify(p)).not.toContain('ravikumar@');
  });

  it('bank: pending until penny drop; never stores the account number; lazy refresh after 5 minutes', async () => {
    razorpay.mockResolvedValueOnce(reply(200, { id: 'acc_ABCDEFGHIJKLMN', settlement_accounts: [{ status: 'penny_drop_pending' }] }));
    const res = await postPayout(req('/api/partner/payout', 'POST', { method: 'bank_account', accountNumber: '50100123456789', confirmAccountNumber: '50100123456789', ifsc: 'hdfc0001234', beneficiaryName: 'Ravi Kumar' }, bearer));
    expect((await res.json()).payout).toMatchObject({ method: 'bank_account', display: 'HDFC0001234 •••• 6789', status: 'pending' });
    expect(JSON.stringify(await Partner.findOne({}).lean())).not.toContain('50100123456789');

    // Checked just now: no Razorpay call
    razorpay.mockClear();
    expect((await (await getPayout(req('/api/partner/payout', 'GET', undefined, bearer))).json()).payout.status).toBe('pending');
    expect(razorpay).not.toHaveBeenCalled();
    await Partner.updateOne({}, { $set: { 'payout.lastCheckedAt': new Date(Date.now() - 6 * 60_000) } });
    razorpay.mockResolvedValueOnce(reply(200, { id: 'acc_ABCDEFGHIJKLMN', settlement_accounts: [{ status: 'active' }] }));
    expect((await (await getPayout(req('/api/partner/payout', 'GET', undefined, bearer))).json()).payout.status).toBe('active');
    expect(String(razorpay.mock.calls[0][0])).toBe('https://api.razorpay.com/v2/accounts/acc_ABCDEFGHIJKLMN');
  });

  it('400 invalid_payout, 422 payout_rejected, 503 payouts_unavailable', async () => {
    const bad = await postPayout(req('/api/partner/payout', 'POST', { method: 'bank_account', accountNumber: '50100123456789', confirmAccountNumber: '5010012345678', ifsc: 'HDFC0001234', beneficiaryName: 'Ravi' }, bearer));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: 'invalid_payout', field: 'confirmAccountNumber' });

    razorpay.mockResolvedValueOnce(reply(422, { error: { description: 'VPA is not active' } }));
    const rejected = await postPayout(req('/api/partner/payout', 'POST', { method: 'upi', vpa: 'ravi@okaxis', beneficiaryName: 'Ravi Kumar' }, bearer));
    expect(rejected.status).toBe(422);
    expect(await rejected.json()).toMatchObject({ code: 'payout_rejected', error: 'VPA is not active' });

    razorpay.mockResolvedValueOnce(reply(403, { error: { description: 'Route feature not enabled' } }));
    const disabled = await postPayout(req('/api/partner/payout', 'POST', { method: 'upi', vpa: 'ravi@okaxis', beneficiaryName: 'Ravi Kumar' }, bearer));
    expect(disabled.status).toBe(503);
    expect(await disabled.json()).toMatchObject({ code: 'payouts_unavailable' });
    expect((await Partner.findOne({}).lean<Record<string, any>>())!.payout).toBeUndefined();
  });

  it('requires partner auth', async () => {
    expect((await getPayout(req('/api/partner/payout', 'GET'))).status).toBe(401);
  });
});
