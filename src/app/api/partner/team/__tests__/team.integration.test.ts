import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeUpstashData } from '../../../../../../test/fakeUpstash';
const mocks = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string; name?: string } },
  sentMail: [] as Array<{ to: string; subject: string; html: string }>,
  invites: [] as Array<{ to: string; shop: string; token: string; inviter: string | null }>,
}));
vi.mock('@upstash/redis', async () => (await import('../../../../../../test/fakeUpstash')).fakeUpstashModule());
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => mocks.session) }));
vi.mock('@/lib/wssClient', () => ({ disconnectDevice: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/jobs/emails', () => ({
  sendPartnerApplicationEmail: vi.fn(async () => undefined),
  sendTeamInviteEmail: vi.fn(async (m: { to: string; shop: string; token: string; inviter: string | null }) => void mocks.invites.push(m)),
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
import PartnerInvite from '@/models/PartnerInvite';
import { GET as listInvites } from '@/app/api/partner/invites/route';
import { GET as previewRoute } from '@/app/api/partner/invites/preview/route';
import { POST as acceptRoute } from '@/app/api/partner/invites/accept/route';
import { POST as declineRoute } from '@/app/api/partner/invites/decline/route';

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
  await Promise.all([User.deleteMany({}), Partner.deleteMany({}), Shop.deleteMany({}), PartnerInvite.deleteMany({})]);
  const u = await User.create({ name: 'Ananya', email: 'owner@example.com', provider: 'email', emailVerified: true });
  const p = await Partner.create({ userId: String(u._id), businessName: 'Ananya Prints', isActive: true, location: { type: 'Point', coordinates: [79.5, 29.2] } });
  await getShopsForPartner(String(p._id), { includeInactive: true });
  const res = await appSignIn('owner@example.com');
  const body = await res.json();
  owner = { id: String(u._id), token: body.accessToken, partnerId: String(p._id) };
});

const invite = (email: string, token = owner.token) => addTeam(req('/api/partner/team', 'POST', { email }, bearer(token)));
/** Invited person signs in to the app (no shop yet) and accepts the offered invitation. */
async function join(email: string) {
  await invite(email);
  const offer = await (await appSignIn(email)).json();
  const res = await acceptRoute(req('/api/partner/invites/accept', 'POST', { id: offer.invites[0].id, deviceName: 'Pixel' }, { authorization: `Bearer ${offer.onboardingToken}` }));
  expect(res.status).toBe(200);
  return (await res.json()).session;
}
const lastLink = () => mocks.invites.at(-1)!.token;

describe('shop team invitations', () => {
  it('inviting adds no one; the email gets a link; the team shows a pending invitation', async () => {
    const res = await invite(' Helper@Example.com ');
    expect(res.status).toBe(201);
    const { team } = await res.json();
    expect(team.members).toEqual([]);
    expect(team.invites).toEqual([expect.objectContaining({ email: 'helper@example.com', expired: false })]);
    expect(mocks.invites).toEqual([expect.objectContaining({ to: 'helper@example.com', shop: 'Ananya Prints', inviter: 'Ananya' })]);
    expect((await Partner.findById(owner.partnerId).lean<{ team?: unknown[] }>())!.team ?? []).toEqual([]);
    // Only the hash of the link is stored
    const stored = await PartnerInvite.findOne({ email: 'helper@example.com' }).lean<{ tokenHash: string }>();
    expect(stored!.tokenHash).not.toContain(lastLink());
  });

  it('app: sign-in offers the invitation; accepting joins the shop with a session', async () => {
    await invite('helper@example.com');
    const res = await appSignIn('helper@example.com');
    expect(res.status).toBe(403);
    const offer = await res.json();
    expect(offer).toMatchObject({ code: 'not_a_partner', invites: [{ shopName: 'Ananya Prints', invitedBy: 'Ananya', id: expect.any(String), expiresAt: expect.any(String) }] });
    const accept = await acceptRoute(req('/api/partner/invites/accept', 'POST', { id: offer.invites[0].id }, { authorization: `Bearer ${offer.onboardingToken}` }));
    expect(accept.status).toBe(200);
    const { session } = await accept.json();
    expect(session).toMatchObject({ success: true, app: 'partner', partnerId: owner.partnerId });
    const profile = await (await getProfile(req('/api/partner/profile', 'GET', undefined, bearer(session.accessToken)))).json();
    expect(profile).toMatchObject({ role: 'member', partner: { businessName: 'Ananya Prints' } });
    // Signing in again goes straight to the shop
    expect((await appSignIn('helper@example.com')).status).toBe(200);
    const team = await (await getTeam(req('/api/partner/team', 'GET', undefined, bearer(owner.token)))).json();
    expect(team.team).toMatchObject({ members: [{ email: 'helper@example.com' }], invites: [] });
  });

  it('website: the link page preview masks the email; accept needs the invited email', async () => {
    await invite('helper@example.com');
    const token = lastLink();
    const preview = await (await previewRoute(req(`/api/partner/invites/preview?token=${token}`, 'GET'))).json();
    expect(preview.invite).toMatchObject({ shopName: 'Ananya Prints', status: 'pending' });
    expect(preview.invite.email).not.toBe('helper@example.com');
    expect(preview.invite.email).toMatch(/^he.+@example\.com$/);
    // Someone else signed in: refused
    const other = await User.create({ name: 'Other', email: 'other@example.com', provider: 'google', emailVerified: true });
    mocks.session = { user: { id: String(other._id), email: 'other@example.com' } };
    const wrong = await acceptRoute(req('/api/partner/invites/accept', 'POST', { token }));
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toMatchObject({ code: 'wrong_email' });
    // The invited person
    const helper = await User.create({ name: 'Helper', email: 'helper@example.com', provider: 'google', emailVerified: true });
    mocks.session = { user: { id: String(helper._id), email: 'helper@example.com' } };
    expect(await (await listInvites(req('/api/partner/invites', 'GET'))).json()).toMatchObject({ invites: [{ shopName: 'Ananya Prints' }] });
    const ok = await acceptRoute(req('/api/partner/invites/accept', 'POST', { token }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ success: true, session: null, partnerId: owner.partnerId });
    expect((await (await previewRoute(req(`/api/partner/invites/preview?token=${token}`, 'GET'))).json()).invite.status).toBe('closed');
  });

  it('declining, cancelling, expiry and resending', async () => {
    await invite('helper@example.com');
    const firstLink = lastLink();
    // Resend: 200, new link, old link dead
    expect((await invite('helper@example.com')).status).toBe(200);
    const secondLink = lastLink();
    expect(secondLink).not.toBe(firstLink);
    expect((await previewRoute(req(`/api/partner/invites/preview?token=${firstLink}`, 'GET'))).status).toBe(404);
    const helper = await User.create({ name: 'Helper', email: 'helper@example.com', provider: 'email', emailVerified: true });
    mocks.session = { user: { id: String(helper._id), email: 'helper@example.com' } };
    // Expired
    await PartnerInvite.updateOne({ email: 'helper@example.com' }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const expired = await acceptRoute(req('/api/partner/invites/accept', 'POST', { token: secondLink }));
    expect(expired.status).toBe(410);
    expect((await (await getTeam(req('/api/partner/team', 'GET', undefined, bearer(owner.token)))).json()).team.invites[0].expired).toBe(true);
    // Resend revives it; decline closes it
    await invite('helper@example.com');
    expect((await declineRoute(req('/api/partner/invites/decline', 'POST', { token: lastLink() }))).status).toBe(200);
    expect((await acceptRoute(req('/api/partner/invites/accept', 'POST', { token: lastLink() }))).status).toBe(404);
    // Cancel by the owner
    await invite('helper@example.com');
    const cancelled = await removeTeam(req('/api/partner/team', 'DELETE', { email: 'helper@example.com' }, bearer(owner.token)));
    expect((await cancelled.json()).team.invites).toEqual([]);
    expect((await acceptRoute(req('/api/partner/invites/accept', 'POST', { token: lastLink() }))).status).toBe(404);
  });

  it('members cannot change payouts, rename the shop or invite people', async () => {
    const member = await join('helper@example.com');
    const h = bearer(member.accessToken);
    const payout = await postPayout(req('/api/partner/payout', 'POST', { method: 'upi', vpa: 'ab@okaxis', beneficiaryName: 'Helper' }, h));
    expect(payout.status).toBe(403);
    expect(await payout.json()).toMatchObject({ code: 'owner_only' });
    expect((await postProfile(req('/api/partner/profile', 'POST', { businessName: 'Hijacked' }, h))).status).toBe(403);
    expect((await invite('x@example.com', member.accessToken)).status).toBe(403);
    expect((await postProfile(req('/api/partner/profile', 'POST', { acceptanceMode: 'manual' }, h))).status).toBe(200);
    // Members don't see invitations
    expect((await (await getTeam(req('/api/partner/team', 'GET', undefined, h))).json()).team.invites).toEqual([]);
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
    const member = await join('helper@example.com');
    const del = await removeTeam(req('/api/partner/team', 'DELETE', { email: 'helper@example.com' }, bearer(owner.token)));
    expect((await del.json()).team.members).toEqual([]);
    expect((await getProfile(req('/api/partner/profile', 'GET', undefined, bearer(member.accessToken)))).status).toBe(401);
    await expect(refreshTokens(member.refreshToken)).rejects.toMatchObject({ status: 401 });
  });

  it('a member may leave; may not remove others', async () => {
    const member = await join('helper@example.com');
    await join('other@example.com');
    const h = bearer(member.accessToken);
    expect((await removeTeam(req('/api/partner/team', 'DELETE', { email: 'other@example.com' }, h))).status).toBe(403);
    expect((await removeTeam(req('/api/partner/team', 'DELETE', { email: 'helper@example.com' }, h))).status).toBe(200);
  });

  it('refuses the owner email, emails of other shops, and more than 5 places (members + open invitations)', async () => {
    expect(await (await invite('owner@example.com')).json()).toMatchObject({ code: 'invalid_email' });
    expect(await (await invite('not-an-email')).json()).toMatchObject({ code: 'invalid_email' });
    const other = await User.create({ name: 'Other', email: 'othershop@example.com', provider: 'email', emailVerified: true });
    await Partner.create({ userId: String(other._id), businessName: 'Other Prints', isActive: true, location: { type: 'Point', coordinates: [77, 28] } });
    expect(await (await invite('othershop@example.com')).json()).toMatchObject({ code: 'email_in_use' });
    await join('a@example.com');
    expect(await (await invite('a@example.com')).json()).toMatchObject({ code: 'already_member' });
    for (const e of ['b', 'c', 'd', 'e']) expect((await invite(`${e}@example.com`)).status).toBe(201);
    expect(await (await invite('f@example.com')).json()).toMatchObject({ code: 'team_full' });
    // Resending an open invitation still works when full
    expect((await invite('b@example.com')).status).toBe(200);
  });

  it('an unverified account with the invited email cannot accept', async () => {
    await invite('helper@example.com');
    const u = await User.create({ name: 'Helper', email: 'helper@example.com', provider: 'email', emailVerified: false });
    mocks.session = { user: { id: String(u._id), email: 'helper@example.com' } };
    const res = await acceptRoute(req('/api/partner/invites/accept', 'POST', { token: lastLink() }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'email_not_verified' });
  });
});
