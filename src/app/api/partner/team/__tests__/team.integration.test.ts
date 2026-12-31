import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeUpstashData } from '../../../../../../test/fakeUpstash';
const mocks = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string; name?: string } },
  sentMail: [] as Array<{ to: string; subject: string; html: string }>,
  invites: [] as Array<{ to: string; shop: string }>,
}));
vi.mock('@upstash/redis', async () => (await import('../../../../../../test/fakeUpstash')).fakeUpstashModule());
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => mocks.session) }));
vi.mock('@/lib/wssClient', () => ({ disconnectDevice: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/jobs/emails', () => ({
  sendPartnerApplicationEmail: vi.fn(async () => undefined),
  sendTeamInviteEmail: vi.fn(async (m: { to: string; shop: string }) => void mocks.invites.push(m)),
}));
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
  teamRateLimit: {},
}));
import User from '@/models/User';
import Partner from '@/models/Partner';
import Shop from '@/models/Shop';
import { POST as sendOtpRoute } from '@/app/api/auth/send-otp/route';
import { POST as verifyOtpRoute } from '@/app/api/mobile/auth/verify-otp/route';
import { GET as getTeam, POST as addTeam, DELETE as removeTeam } from '@/app/api/partner/team/route';
import { GET as getProfile, POST as postProfile } from '@/app/api/partner/profile/route';
import { POST as postPayout } from '@/app/api/partner/payout/route';
import { refreshTokens } from '@/lib/partnerAuth/service';
import { getShopsForPartner } from '@/lib/shops/service';

let mongo: MongoMemoryServer;
const req = (url: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${url}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function appSignIn(email: string) {
  await sendOtpRoute(req('/api/auth/send-otp', 'POST', { email, purpose: 'app_signin' }));
  const otp = /letter-spacing: 5px;">(\d{6})</.exec(mocks.sentMail.at(-1)!.html)![1];
  return verifyOtpRoute(req('/api/mobile/auth/verify-otp', 'POST', { email, otp, app: 'partner', platform: 'android', deviceName: 'Pixel' }));
}
const bearer = (t: string) => ({ authorization: `Bearer ${t}`, 'x-app-platform': 'mobile' });

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('team');
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
  await Partner.syncIndexes();
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});
let owner: { id: string; token: string; partnerId: string };
beforeEach(async () => {
  vi.stubEnv('PARTNER_JWT_SECRET', 'p'.repeat(40));
  vi.stubEnv('NEXTAUTH_SECRET', 'n'.repeat(32));
  vi.stubEnv('OTP_PEPPER', 'o'.repeat(40));
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://fake-upstash.test');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token');
  vi.stubEnv('MIN_DESKTOP_APP_VERSION', '');
  vi.stubEnv('MIN_MOBILE_APP_VERSION', '');
  fakeUpstashData().clear();
  mocks.session = null;
  mocks.sentMail.length = 0;
  mocks.invites.length = 0;
  await Promise.all([User.deleteMany({}), Partner.deleteMany({}), Shop.deleteMany({})]);
  const u = await User.create({ name: 'Ananya', email: 'owner@example.com', provider: 'email', emailVerified: true });
  const p = await Partner.create({ userId: String(u._id), businessName: 'Ananya Prints', isActive: true, location: { type: 'Point', coordinates: [79.5, 29.2] } });
  await getShopsForPartner(String(p._id), { includeInactive: true });
  const res = await appSignIn('owner@example.com');
  const body = await res.json();
  owner = { id: String(u._id), token: body.accessToken, partnerId: String(p._id) };
});

describe('shop team', () => {
  it('owner adds an email; that person signs in to the same shop as a member', async () => {
    const add = await addTeam(req('/api/partner/team', 'POST', { email: ' Helper@Example.com ' }, bearer(owner.token)));
    expect(add.status).toBe(201);
    const { team } = await add.json();
    expect(team).toMatchObject({ owner: { email: 'owner@example.com' }, members: [{ email: 'helper@example.com' }], limit: 5, role: 'owner' });
    expect(mocks.invites).toEqual([{ to: 'helper@example.com', shop: 'Ananya Prints' }]);

    const res = await appSignIn('helper@example.com');
    expect(res.status).toBe(200);
    const member = await res.json();
    expect(member.partnerId).toBe(owner.partnerId);
    const profile = await (await getProfile(req('/api/partner/profile', 'GET', undefined, bearer(member.accessToken)))).json();
    expect(profile).toMatchObject({ success: true, role: 'member', partner: { businessName: 'Ananya Prints' } });
  });

  it('members cannot change payouts, rename the shop or add people', async () => {
    await addTeam(req('/api/partner/team', 'POST', { email: 'helper@example.com' }, bearer(owner.token)));
    const member = await (await appSignIn('helper@example.com')).json();
    const h = bearer(member.accessToken);
    const payout = await postPayout(req('/api/partner/payout', 'POST', { method: 'upi', vpa: 'ab@okaxis', beneficiaryName: 'Helper' }, h));
    expect(payout.status).toBe(403);
    expect(await payout.json()).toMatchObject({ code: 'owner_only' });
    const rename = await postProfile(req('/api/partner/profile', 'POST', { businessName: 'Hijacked' }, h));
    expect(rename.status).toBe(403);
    const add = await addTeam(req('/api/partner/team', 'POST', { email: 'x@example.com' }, h));
    expect(add.status).toBe(403);
    // Other settings still work for members
    const ok = await postProfile(req('/api/partner/profile', 'POST', { acceptanceMode: 'manual' }, h));
    expect(ok.status).toBe(200);
  });

  it('owner renames the shop; shop 1 follows; bad names are refused', async () => {
    const bad = await postProfile(req('/api/partner/profile', 'POST', { businessName: ' a ' }, bearer(owner.token)));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: 'invalid_name', field: 'businessName' });
    const res = await postProfile(req('/api/partner/profile', 'POST', { businessName: '  Ananya   Xerox ' }, bearer(owner.token)));
    expect(res.status).toBe(200);
    expect((await Partner.findById(owner.partnerId).lean<{ businessName: string }>())!.businessName).toBe('Ananya Xerox');
    expect((await Shop.findOne({ partnerId: owner.partnerId, autoCreated: true }).lean<{ name: string }>())!.name).toBe('Ananya Xerox');
  });

  it('removing a member cuts off their requests and refresh token at once', async () => {
    await addTeam(req('/api/partner/team', 'POST', { email: 'helper@example.com' }, bearer(owner.token)));
    const member = await (await appSignIn('helper@example.com')).json();
    const del = await removeTeam(req('/api/partner/team', 'DELETE', { email: 'helper@example.com' }, bearer(owner.token)));
    expect(del.status).toBe(200);
    expect((await del.json()).team.members).toEqual([]);
    const after = await getProfile(req('/api/partner/profile', 'GET', undefined, bearer(member.accessToken)));
    expect(after.status).toBe(401);
    await expect(refreshTokens(member.refreshToken)).rejects.toMatchObject({ status: 401 });
  });

  it('a member may leave; may not remove others', async () => {
    await addTeam(req('/api/partner/team', 'POST', { email: 'helper@example.com' }, bearer(owner.token)));
    await addTeam(req('/api/partner/team', 'POST', { email: 'other@example.com' }, bearer(owner.token)));
    const member = await (await appSignIn('helper@example.com')).json();
    const h = bearer(member.accessToken);
    expect((await removeTeam(req('/api/partner/team', 'DELETE', { email: 'other@example.com' }, h))).status).toBe(403);
    expect((await removeTeam(req('/api/partner/team', 'DELETE', { email: 'helper@example.com' }, h))).status).toBe(200);
  });

  it('refuses the owner email, duplicates, emails of other shops, and more than 5', async () => {
    const add = (email: string) => addTeam(req('/api/partner/team', 'POST', { email }, bearer(owner.token)));
    expect(await (await add('owner@example.com')).json()).toMatchObject({ code: 'invalid_email' });
    expect(await (await add('not-an-email')).json()).toMatchObject({ code: 'invalid_email' });
    await add('a@example.com');
    expect(await (await add('A@example.com')).json()).toMatchObject({ code: 'already_member' });
    const other = await User.create({ name: 'Other', email: 'othershop@example.com', provider: 'email', emailVerified: true });
    await Partner.create({ userId: String(other._id), businessName: 'Other Prints', isActive: true, location: { type: 'Point', coordinates: [77, 28] } });
    expect(await (await add('othershop@example.com')).json()).toMatchObject({ code: 'email_in_use' });
    for (const e of ['b', 'c', 'd', 'e']) expect((await add(`${e}@example.com`)).status).toBe(201);
    expect(await (await add('f@example.com')).json()).toMatchObject({ code: 'team_full' });
    const team = await (await getTeam(req('/api/partner/team', 'GET', undefined, bearer(owner.token)))).json();
    expect(team.team.members).toHaveLength(5);
  });

  it('an unverified account with a team email gets no access', async () => {
    await addTeam(req('/api/partner/team', 'POST', { email: 'helper@example.com' }, bearer(owner.token)));
    const u = await User.create({ name: 'Helper', email: 'helper@example.com', provider: 'email', emailVerified: false });
    mocks.session = { user: { id: String(u._id), email: 'helper@example.com' } };
    const res = await getProfile(req('/api/partner/profile', 'GET'));
    expect(await res.json()).toEqual({ success: true, partner: null });
  });
});
