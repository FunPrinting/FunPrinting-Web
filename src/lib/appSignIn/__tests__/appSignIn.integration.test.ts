import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { getToken } from 'next-auth/jwt';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeUpstashData } from '../../../../test/fakeUpstash';

const mocks = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string; name?: string } },
  sentMail: [] as Array<{ to: string; subject: string; html: string }>,
}));

vi.mock('@upstash/redis', async () => (await import('../../../../test/fakeUpstash')).fakeUpstashModule());
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => mocks.session) }));
vi.mock('@/lib/wssClient', () => ({ disconnectDevice: vi.fn(async () => ({ ok: true })) }));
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
  customerDeviceAuthRateLimit: {},
}));

import { getAuthOptions } from '@/lib/auth';
import { GOOGLE_CERTS_URL, resetGoogleKeyCache } from '@/lib/appSignIn/googleIdToken';
import { CUSTOMER_APP_CALLBACK, CUSTOMER_DESKTOP_CALLBACK, PARTNER_APP_CALLBACK, isAllowedAppRedirect } from '@/lib/appSignIn/redirect';
import { clearCustomerDeviceCache } from '@/lib/customerAuth/service';
import { requirePartnerToken, requireUser } from '@/lib/authz';
import User from '@/models/User';
import Partner from '@/models/Partner';
import CustomerDevice from '@/models/CustomerDevice';
import PartnerDevice from '@/models/PartnerDevice';
import { POST as sendOtpRoute } from '@/app/api/auth/send-otp/route';
import { POST as websiteVerifyOtpRoute } from '@/app/api/auth/verify-otp/route';
import { POST as verifyOtpRoute } from '@/app/api/mobile/auth/verify-otp/route';
import { POST as nativeRoute } from '@/app/api/mobile/auth/google/native/route';
import { GET as startRoute } from '@/app/api/mobile/auth/google/start/route';
import { GET as completeRoute } from '@/app/api/mobile/auth/google/complete/route';
import { POST as exchangeRoute } from '@/app/api/mobile/auth/google/exchange/route';
import { POST as desktopSessionRoute } from '@/app/api/mobile/auth/desktop-session/route';
import { POST as customerRefreshRoute } from '@/app/api/customer/device-auth/refresh/route';
import { POST as customerLogoutRoute } from '@/app/api/customer/device-auth/logout/route';
import { POST as partnerTokenRoute } from '@/app/api/partner/device-auth/token/route';

const CUSTOMER_SECRET = 'c'.repeat(40);
const PARTNER_SECRET = 'p'.repeat(40);
const NEXTAUTH_SECRET = 'n'.repeat(32);
const CLIENT_ID = '123456789-web.apps.googleusercontent.com';

const googleKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const strangerKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const googleJwk = { ...googleKey.publicKey.export({ format: 'jwk' }), kid: 'google-kid-1', use: 'sig', alg: 'RS256' };

let mongo: MongoMemoryServer;
let fetchMock: ReturnType<typeof vi.fn>;

const json = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${url}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

function idToken(claims: Record<string, unknown> = {}, opts: { key?: crypto.KeyObject; kid?: string } = {}) {
  const payload = {
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: 'google-sub-123',
    email: 'gita@gmail.com',
    email_verified: true,
    name: 'Gita',
    picture: 'https://lh3.googleusercontent.com/a/gita',
    ...claims,
  };
  return jwt.sign(payload, opts.key ?? googleKey.privateKey, {
    algorithm: 'RS256',
    keyid: opts.kid ?? 'google-kid-1',
    ...('exp' in claims ? {} : { expiresIn: 3600 }),
  });
}

async function sendAppCode(email: string): Promise<string> {
  const res = await sendOtpRoute(json('/api/auth/send-otp', { email, purpose: 'app_signin' }));
  expect(res.status).toBe(200);
  const mail = mocks.sentMail.at(-1)!;
  expect(mail.to).toBe(email.toLowerCase());
  return /letter-spacing: 5px;">(\d{6})</.exec(mail.html)![1];
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('appsignin');
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  vi.stubEnv('CUSTOMER_JWT_SECRET', CUSTOMER_SECRET);
  vi.stubEnv('PARTNER_JWT_SECRET', PARTNER_SECRET);
  vi.stubEnv('NEXTAUTH_SECRET', NEXTAUTH_SECRET);
  vi.stubEnv('NEXTAUTH_URL', 'http://localhost:3000');
  vi.stubEnv('GOOGLE_CLIENT_ID', CLIENT_ID);
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'google-secret');
  vi.stubEnv('OTP_PEPPER', 'o'.repeat(40));
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://fake-upstash.test');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token');
  vi.stubEnv('COOKIE_DOMAIN', '');
  vi.stubEnv('MIN_DESKTOP_APP_VERSION', '');
  vi.stubEnv('MIN_MOBILE_APP_VERSION', '');
  fakeUpstashData().clear();
  resetGoogleKeyCache();
  clearCustomerDeviceCache();
  mocks.session = null;
  mocks.sentMail = [];
  fetchMock = vi.fn(async (url: unknown) => {
    if (String(url) === GOOGLE_CERTS_URL) {
      return new Response(JSON.stringify({ keys: [googleJwk] }), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=21600' } });
    }
    throw new Error(`unexpected fetch ${String(url)}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
});

// ---------------------------------------------------------------------------------------

describe('POST /api/mobile/auth/verify-otp', () => {
  it('customer: a new email gets a verified account and the customer app session; the code is single use', async () => {
    const code = await sendAppCode('New.Person@Example.com');
    expect(mocks.sentMail[0].subject).toMatch(/sign-in code/i);

    const res = await verifyOtpRoute(json('/api/mobile/auth/verify-otp', { email: 'new.person@example.com', otp: code, app: 'customer', platform: 'android', deviceName: 'Pixel 8', appVersion: '1.4.0' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    const user = await User.findOne({ email: 'new.person@example.com' }).lean<{ _id: unknown; provider: string; emailVerified: boolean; name: string; role: string; password?: string }>();
    expect(user).toMatchObject({ provider: 'email', emailVerified: true, name: 'new.person', role: 'customer' });
    expect(user!.password).toBeUndefined();
    expect(body).toMatchObject({
      success: true,
      app: 'customer',
      tokenType: 'Bearer',
      expiresIn: 900,
      user: { id: String(user!._id), email: 'new.person@example.com', name: 'new.person' },
    });
    expect(typeof body.refreshToken).toBe('string');
    expect(typeof body.refreshTokenExpiresAt).toBe('string');
    const claims = jwt.verify(body.accessToken, CUSTOMER_SECRET, { audience: 'funprinting-customer-app' }) as jwt.JwtPayload;
    expect(claims).toMatchObject({ sub: String(user!._id), did: body.deviceId, typ: 'customer_access' });
    const device = await CustomerDevice.findOne({ deviceId: body.deviceId }).lean();
    expect(device).toMatchObject({ platform: 'android', name: 'Pixel 8', appVersion: '1.4.0' });

    // works with the existing customer APIs and refresh
    const me = await requireUser(new NextRequest('http://localhost/x', { headers: { authorization: `Bearer ${body.accessToken}` } }));
    expect(me).toMatchObject({ id: String(user!._id), authMethod: 'customer_app' });
    const refreshed = await customerRefreshRoute(json('/api/customer/device-auth/refresh', { refreshToken: body.refreshToken }));
    expect(refreshed.status).toBe(200);

    const again = await verifyOtpRoute(json('/api/mobile/auth/verify-otp', { email: 'new.person@example.com', otp: code, app: 'customer', platform: 'android' }));
    expect(again.status).toBe(401);
    expect(await again.json()).toMatchObject({ success: false, code: 'otp_expired' });
  });

  it('wrong code: 401 invalid_otp with tries left; a website verification code does not sign in', async () => {
    await User.create({ name: 'Asha', email: 'asha@example.com', provider: 'email', emailVerified: true });
    const code = await sendAppCode('asha@example.com');
    const wrong = code === '111111' ? '222222' : '111111';
    const res = await verifyOtpRoute(json('/api/mobile/auth/verify-otp', { email: 'asha@example.com', otp: wrong, app: 'customer', platform: 'ios' }));
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'invalid_otp', attemptsLeft: 4 });

    await sendOtpRoute(json('/api/auth/send-otp', { email: 'web@example.com' }));
    const webCode = /letter-spacing: 5px;">(\d{6})</.exec(mocks.sentMail.at(-1)!.html)![1];
    const viaApp = await verifyOtpRoute(json('/api/mobile/auth/verify-otp', { email: 'web@example.com', otp: webCode, app: 'customer', platform: 'ios' }));
    expect(viaApp.status).toBe(401);
    // ...and the website check still works with it
    const viaWeb = await websiteVerifyOtpRoute(json('/api/auth/verify-otp', { email: 'web@example.com', otp: webCode }));
    expect(viaWeb.status).toBe(200);
  });

  it('verifies an unverified registered account and removes the password nobody proved', async () => {
    await User.create({ name: 'Squat', email: 'victim@example.com', provider: 'email', emailVerified: false, password: await bcrypt.hash('attacker-pw', 4) });
    const code = await sendAppCode('victim@example.com');
    const res = await verifyOtpRoute(json('/api/mobile/auth/verify-otp', { email: 'victim@example.com', otp: code, app: 'customer', platform: 'android' }));
    expect(res.status).toBe(200);
    const user = await User.findOne({ email: 'victim@example.com' }).lean<{ emailVerified: boolean; password?: string }>();
    expect(user!.emailVerified).toBe(true);
    expect(user!.password).toBeUndefined();
  });

  it('partner without a shop: 403 not_a_partner', async () => {
    const code = await sendAppCode('noshop@example.com');
    const res = await verifyOtpRoute(json('/api/mobile/auth/verify-otp', { email: 'noshop@example.com', otp: code, app: 'partner', platform: 'android' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      success: false,
      code: 'not_a_partner',
      error: 'This account has no print shop yet.',
      applyUrl: '/partner',
      onboardingToken: expect.stringMatching(/^po1\./), invites: [],
      email: 'noshop@example.com',
      name: expect.anything(),
    });
    expect(await PartnerDevice.countDocuments()).toBe(0);
  });

  it('partner awaiting approval: 403 partner_pending_approval (same rule as partner device sign-in)', async () => {
    const u = await User.create({ name: 'Pending', email: 'pending@example.com', provider: 'email', emailVerified: true });
    await Partner.create({ userId: String(u._id), businessName: 'Pending Prints', isActive: false, location: { type: 'Point', coordinates: [77, 28] } });
    const code = await sendAppCode('pending@example.com');
    const res = await verifyOtpRoute(json('/api/mobile/auth/verify-otp', { email: 'pending@example.com', otp: code, app: 'partner', platform: 'android' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'partner_pending_approval', applyUrl: '/partner/dashboard' });
  });

  it('shop registered in-app and waiting for approval: the phone app gets a session to finish setup', async () => {
    const u = await User.create({ name: 'Newbie', email: 'newbie@example.com', provider: 'email', emailVerified: true });
    await Partner.create({ userId: String(u._id), businessName: 'Newbie Prints', isActive: false, pendingApproval: true, location: { type: 'Point', coordinates: [77, 28] } });
    const code = await sendAppCode('newbie@example.com');
    const res = await verifyOtpRoute(json('/api/mobile/auth/verify-otp', { email: 'newbie@example.com', otp: code, app: 'partner', platform: 'android' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, app: 'partner' });
  });

  it('partner with an approved shop: partner device session in both field styles; refresh works on the existing route', async () => {
    const u = await User.create({ name: 'Ravi', email: 'ravi@example.com', provider: 'email', emailVerified: true });
    const partner = await Partner.create({ userId: String(u._id), businessName: 'Ravi Prints', isActive: true, location: { type: 'Point', coordinates: [77, 28] } });
    const code = await sendAppCode('ravi@example.com');
    const res = await verifyOtpRoute(json('/api/mobile/auth/verify-otp', { email: 'ravi@example.com', otp: code, app: 'partner', platform: 'ios', deviceName: 'iPhone', appVersion: '2.1.0' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      success: true,
      app: 'partner',
      tokenType: 'Bearer',
      expiresIn: 900,
      partnerId: String(partner._id),
      user: { id: String(u._id), email: 'ravi@example.com', name: 'Ravi' },
      token_type: 'Bearer',
      expires_in: 900,
      partner_id: String(partner._id),
    });
    expect(body.access_token).toBe(body.accessToken);
    expect(body.refresh_token).toBe(body.refreshToken);
    expect(body.device_id).toBe(body.deviceId);
    expect(body.refresh_token_expires_at).toBe(body.refreshTokenExpiresAt);
    const claims = requirePartnerToken(new Request('http://x', { headers: { authorization: `Bearer ${body.accessToken}` } }));
    expect(claims).toMatchObject({ userId: String(u._id), partnerId: String(partner._id), deviceId: body.deviceId });
    expect(await PartnerDevice.findOne({ deviceId: body.deviceId }).lean()).toMatchObject({ platform: 'mobile', name: 'iPhone', appVersion: '2.1.0' });

    const refreshed = await partnerTokenRoute(json('/api/partner/device-auth/token', { grant_type: 'refresh_token', refresh_token: body.refreshToken }));
    expect(refreshed.status).toBe(200);
    expect((await refreshed.json()).device_id).toBe(body.deviceId);
  });

  it('partner app below the version floor: 426 upgrade_required', async () => {
    vi.stubEnv('MIN_MOBILE_APP_VERSION', '2.0.0');
    const u = await User.create({ name: 'Old', email: 'old@example.com', provider: 'email', emailVerified: true });
    await Partner.create({ userId: String(u._id), businessName: 'Old Prints', isActive: true, location: { type: 'Point', coordinates: [77, 28] } });
    const code = await sendAppCode('old@example.com');
    const res = await verifyOtpRoute(json('/api/mobile/auth/verify-otp', { email: 'old@example.com', otp: code, app: 'partner', platform: 'android', appVersion: '1.9.0' }));
    expect(res.status).toBe(426);
    expect(await res.json()).toMatchObject({ code: 'upgrade_required' });
  });

  it('rejects bad input', async () => {
    for (const body of [
      { email: 'a@example.com', otp: '12345', app: 'customer', platform: 'android' },
      { email: 'a@example.com', otp: '123456', app: 'admin', platform: 'android' },
      { email: 'a@example.com', otp: '123456', app: 'customer', platform: 'web' },
      { email: 'nope', otp: '123456', app: 'customer', platform: 'android' },
    ]) {
      const res = await verifyOtpRoute(json('/api/mobile/auth/verify-otp', body));
      expect(res.status).toBe(400);
    }
  });
});

// ---------------------------------------------------------------------------------------

describe('POST /api/mobile/auth/google/native', () => {
  const post = (token: string, extra: Record<string, unknown> = {}) =>
    nativeRoute(json('/api/mobile/auth/google/native', { idToken: token, app: 'customer', platform: 'android', deviceName: 'Pixel', ...extra }));

  it('creates the user like the website Google sign-in and returns the customer session; keys are cached', async () => {
    const res = await post(idToken());
    expect(res.status).toBe(200);
    const body = await res.json();
    const user = await User.findOne({ email: 'gita@gmail.com' }).lean<Record<string, unknown>>();
    expect(user).toMatchObject({
      name: 'Gita',
      provider: 'google',
      providerId: 'google-sub-123',
      emailVerified: true,
      profilePicture: 'https://lh3.googleusercontent.com/a/gita',
      role: 'customer',
      phone: '',
    });
    expect(user!.lastLogin).toBeInstanceOf(Date);
    expect(body).toMatchObject({ success: true, app: 'customer', user: { id: String(user!._id), email: 'gita@gmail.com', name: 'Gita' } });

    // existing account (same email): updated, not duplicated
    const second = await post(idToken({ picture: 'https://lh3.googleusercontent.com/a/new' }));
    expect(second.status).toBe(200);
    expect(await User.countDocuments({ email: 'gita@gmail.com' })).toBe(1);
    expect((await User.findOne({ email: 'gita@gmail.com' }).lean<{ profilePicture: string }>())!.profilePicture).toBe('https://lh3.googleusercontent.com/a/new');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('makes the same account as the website NextAuth Google sign-in', async () => {
    const ok = await getAuthOptions().callbacks!.signIn!({
      user: { id: 'web-sub-9', email: 'webby@gmail.com', name: 'Webby', image: 'https://lh3.googleusercontent.com/a/w' },
      account: { provider: 'google', type: 'oauth', providerAccountId: 'web-sub-9' },
    });
    expect(ok).toBe(true);
    await post(idToken({ sub: 'app-sub-9', email: 'appy@gmail.com', name: 'Appy', picture: 'https://lh3.googleusercontent.com/a/a' }));
    const pick = (u: Record<string, unknown> | null) => {
      const { provider, emailVerified, role, phone, isActive } = u || {};
      return { provider, emailVerified, role, phone, isActive, hasPicture: Boolean(u?.profilePicture), hasProviderId: Boolean(u?.providerId), hasLastLogin: Boolean(u?.lastLogin) };
    };
    const web = await User.findOne({ email: 'webby@gmail.com' }).lean<Record<string, unknown>>();
    const app = await User.findOne({ email: 'appy@gmail.com' }).lean<Record<string, unknown>>();
    expect(pick(app)).toEqual(pick(web));
    expect(Object.keys(app!).sort()).toEqual(Object.keys(web!).sort());
  });

  it('partner app without a shop: 403 not_a_partner', async () => {
    const res = await post(idToken(), { app: 'partner' });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'not_a_partner', applyUrl: '/partner', onboardingToken: expect.stringMatching(/^po1\./), email: 'gita@gmail.com', name: 'Gita' });
  });

  it.each([
    ['wrong_audience', () => idToken({ aud: '999-other.apps.googleusercontent.com' }), 401],
    ['expired', () => idToken({ exp: Math.floor(Date.now() / 1000) - 120, iat: Math.floor(Date.now() / 1000) - 4000 }), 401],
    ['email_not_verified', () => idToken({ email_verified: false }), 401],
    ['invalid', () => idToken({ iss: 'https://evil.example.com' }), 401],
    ['invalid', () => idToken({}, { key: strangerKey.privateKey }), 401],
    ['invalid', () => idToken({}, { kid: 'unknown-kid' }), 401],
    ['invalid', () => idToken({ email: undefined }), 401],
    ['invalid', () => jwt.sign({ iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: 's', email: 'x@y.com', email_verified: true, pad: 'x'.repeat(100) }, 'hmac-secret', { algorithm: 'HS256', keyid: 'google-kid-1', expiresIn: 600 }), 401],
  ])('%s', async (code, make, status) => {
    const res = await post(make());
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ success: false, code });
    expect(await User.countDocuments()).toBe(0);
  });

  it('not_configured: 503 when GOOGLE_CLIENT_ID is unset', async () => {
    vi.stubEnv('GOOGLE_CLIENT_ID', '');
    const res = await post(idToken());
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'not_configured' });
  });

  it('keys_unavailable: 503 when Google keys cannot be fetched', async () => {
    fetchMock.mockImplementation(async () => new Response('down', { status: 500 }));
    const res = await post(idToken());
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'keys_unavailable' });
  });
});

// ---------------------------------------------------------------------------------------

const startUrl = (q: Record<string, string>) => new NextRequest(`http://localhost/api/mobile/auth/google/start?${new URLSearchParams(q)}`);

async function browserSignIn(opts: { app?: 'customer' | 'partner'; redirectUri?: string; state?: string; user: { id: string; email: string } }) {
  const start = await startRoute(startUrl({ app: opts.app ?? 'customer', redirect_uri: opts.redirectUri ?? CUSTOMER_APP_CALLBACK, state: opts.state ?? 'app-state-0001' }));
  expect(start.status).toBe(302);
  const flowCookie = start.cookies.get('fp_app_signin')!;
  mocks.session = { user: opts.user };
  const done = await completeRoute(new NextRequest('http://localhost/api/mobile/auth/google/complete', { headers: { cookie: `fp_app_signin=${flowCookie.value}` } }));
  mocks.session = null;
  const location = done.headers.get('location') || '';
  return { start, flowCookie, done, location, code: new URL(location).searchParams.get('code') || '' };
}

describe('browser Google sign-in: start → NextAuth → complete → exchange', () => {
  let user: { id: string; email: string };
  beforeEach(async () => {
    const u = await User.create({ name: 'Mira', email: 'mira@example.com', provider: 'google', providerId: 'g-mira', emailVerified: true });
    user = { id: String(u._id), email: 'mira@example.com' };
  });

  it('only allowlisted redirect URIs; anything else is a 400 without a redirect', async () => {
    for (const [app, uri] of [
      ['customer', 'https://evil.example.com/cb'],
      ['customer', 'funprinting://auth/callback/../x'],
      ['customer', 'funprinting://callback'],
      ['customer', PARTNER_APP_CALLBACK],
      ['partner', CUSTOMER_APP_CALLBACK],
      ['partner', CUSTOMER_DESKTOP_CALLBACK],
      ['admin', CUSTOMER_APP_CALLBACK],
      ['customer', 'javascript:alert(1)'],
    ]) {
      const res = await startRoute(startUrl({ app, redirect_uri: uri, state: 'app-state-0001' }));
      expect(res.status, `${app} ${uri}`).toBe(400);
      expect(res.headers.get('location')).toBeNull();
    }
    // a missing or tiny state is refused too
    expect((await startRoute(startUrl({ app: 'customer', redirect_uri: CUSTOMER_APP_CALLBACK, state: 'x' }))).status).toBe(400);
    expect((await startRoute(startUrl({ app: 'customer', redirect_uri: CUSTOMER_APP_CALLBACK }))).status).toBe(400);
  });

  it('Expo development schemes only outside production', () => {
    expect(isAllowedAppRedirect('customer', 'exp://192.168.1.5:8081/--/auth/callback', false)).toBe(true);
    expect(isAllowedAppRedirect('partner', 'exp+funprinting-partner://auth/callback', false)).toBe(true);
    expect(isAllowedAppRedirect('customer', 'exp://192.168.1.5:8081/--/auth/callback', true)).toBe(false);
    expect(isAllowedAppRedirect('partner', 'exp+funprinting-partner://auth/callback', true)).toBe(false);
    expect(isAllowedAppRedirect('customer', CUSTOMER_APP_CALLBACK, true)).toBe(true);
    expect(isAllowedAppRedirect('customer', CUSTOMER_DESKTOP_CALLBACK, true)).toBe(true);
    expect(isAllowedAppRedirect('partner', PARTNER_APP_CALLBACK, true)).toBe(true);
  });

  it('start runs the website Google sign-in with a browser-bound flow cookie', async () => {
    const res = await startRoute(startUrl({ app: 'customer', redirect_uri: CUSTOMER_APP_CALLBACK, state: 'app-state-0001' }));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('http://localhost/auth/app-signin');
    const setCookie = res.headers.get('set-cookie') || '';
    expect(setCookie).toMatch(/fp_app_signin=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=lax/i);
    expect(setCookie).toMatch(/Path=\/api\/mobile\/auth\/google/);
    // the app's state is not in the browser URL or cookie
    expect(setCookie).not.toContain('app-state-0001');
  });

  it('start without Google configured sends the app an error with its state', async () => {
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '');
    const res = await startRoute(startUrl({ app: 'customer', redirect_uri: CUSTOMER_APP_CALLBACK, state: 'app-state-0001' }));
    expect(res.headers.get('location')).toBe(`${CUSTOMER_APP_CALLBACK}?error=not_configured&state=app-state-0001`);
  });

  it('complete echoes state, issues a 60 s single-use code, and exchange gives the session once', async () => {
    const { done, location, code } = await browserSignIn({ user, state: 'st/ate+with=chars' });
    expect(done.status).toBe(302);
    expect(location.startsWith(`${CUSTOMER_APP_CALLBACK}?`)).toBe(true);
    expect(new URL(location).searchParams.get('state')).toBe('st/ate+with=chars');
    expect(code.length).toBeGreaterThanOrEqual(40);
    // stored hashed, 60 s
    const stored = [...fakeUpstashData().entries()].find(([k]) => k.startsWith('appsignin:code:'))!;
    expect(stored[0]).not.toContain(code);
    expect(stored[1].until! - Date.now()).toBeLessThanOrEqual(60_000);
    expect(stored[1].until! - Date.now()).toBeGreaterThan(55_000);

    const res = await exchangeRoute(json('/api/mobile/auth/google/exchange', { code, redirectUri: CUSTOMER_APP_CALLBACK, app: 'customer', platform: 'ios', deviceName: 'iPhone' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, app: 'customer', user: { id: user.id, email: 'mira@example.com' } });

    const again = await exchangeRoute(json('/api/mobile/auth/google/exchange', { code, redirectUri: CUSTOMER_APP_CALLBACK, app: 'customer', platform: 'ios' }));
    expect(again.status).toBe(401);
    expect(await again.json()).toMatchObject({ code: 'invalid_code' });
  });

  it('the flow cookie is single use and required', async () => {
    const { flowCookie } = await browserSignIn({ user });
    mocks.session = { user };
    const replay = await completeRoute(new NextRequest('http://localhost/api/mobile/auth/google/complete', { headers: { cookie: `fp_app_signin=${flowCookie.value}` } }));
    expect(replay.status).toBe(400);
    expect(replay.headers.get('location')).toBeNull();
    const none = await completeRoute(new NextRequest('http://localhost/api/mobile/auth/google/complete'));
    expect(none.status).toBe(400);
  });

  it('complete without a website session sends login_required back to the app', async () => {
    const start = await startRoute(startUrl({ app: 'customer', redirect_uri: CUSTOMER_APP_CALLBACK, state: 'app-state-0002' }));
    const done = await completeRoute(new NextRequest('http://localhost/api/mobile/auth/google/complete', { headers: { cookie: `fp_app_signin=${start.cookies.get('fp_app_signin')!.value}` } }));
    expect(done.headers.get('location')).toBe(`${CUSTOMER_APP_CALLBACK}?error=login_required&state=app-state-0002`);
  });

  it('the code expires after 60 s', async () => {
    const { code } = await browserSignIn({ user });
    for (const [k, e] of fakeUpstashData()) if (k.startsWith('appsignin:code:')) e.until = Date.now() - 1;
    const res = await exchangeRoute(json('/api/mobile/auth/google/exchange', { code, redirectUri: CUSTOMER_APP_CALLBACK, app: 'customer', platform: 'android' }));
    expect(res.status).toBe(401);
  });

  it('the code is bound to its redirect URI and app, and is spent by a wrong try', async () => {
    const a = await browserSignIn({ user });
    const wrongRedirect = await exchangeRoute(json('/api/mobile/auth/google/exchange', { code: a.code, redirectUri: 'exp://10.0.0.2:8081/--/auth/callback', app: 'customer', platform: 'android' }));
    expect(wrongRedirect.status).toBe(401);
    const right = await exchangeRoute(json('/api/mobile/auth/google/exchange', { code: a.code, redirectUri: CUSTOMER_APP_CALLBACK, app: 'customer', platform: 'android' }));
    expect(right.status).toBe(401);

    const b = await browserSignIn({ user });
    const wrongApp = await exchangeRoute(json('/api/mobile/auth/google/exchange', { code: b.code, redirectUri: CUSTOMER_APP_CALLBACK, app: 'partner', platform: 'android' }));
    expect(wrongApp.status).toBe(401);
    expect(await CustomerDevice.countDocuments()).toBe(0);
    expect(await PartnerDevice.countDocuments()).toBe(0);
  });

  it('the desktop callback only works with platform desktop', async () => {
    const { code } = await browserSignIn({ user, redirectUri: CUSTOMER_DESKTOP_CALLBACK });
    const res = await exchangeRoute(json('/api/mobile/auth/google/exchange', { code, redirectUri: CUSTOMER_DESKTOP_CALLBACK, app: 'customer', platform: 'android' }));
    expect(res.status).toBe(400);
  });

  it('partner app: allowlisted scheme, not_a_partner without a shop', async () => {
    const { code, location } = await browserSignIn({ user, app: 'partner', redirectUri: PARTNER_APP_CALLBACK });
    expect(location.startsWith(`${PARTNER_APP_CALLBACK}?`)).toBe(true);
    const res = await exchangeRoute(json('/api/mobile/auth/google/exchange', { code, redirectUri: PARTNER_APP_CALLBACK, app: 'partner', platform: 'android' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'not_a_partner' });
  });
});

// ---------------------------------------------------------------------------------------

describe('POST /api/mobile/auth/desktop-session', () => {
  let userId = '';
  beforeEach(async () => {
    const u = await User.create({
      name: 'Dev Desk',
      email: 'desk@example.com',
      provider: 'email',
      emailVerified: true,
      password: await bcrypt.hash('correct horse', 4),
      profilePicture: 'https://cdn.example.com/desk.png',
      role: 'customer',
    });
    userId = String(u._id);
  });

  async function desktopSignIn(): Promise<{ accessToken: string; refreshToken: string; deviceId: string }> {
    const { code } = await browserSignIn({ user: { id: userId, email: 'desk@example.com' }, redirectUri: CUSTOMER_DESKTOP_CALLBACK });
    const res = await exchangeRoute(json('/api/mobile/auth/google/exchange', { code, redirectUri: CUSTOMER_DESKTOP_CALLBACK, app: 'customer', platform: 'desktop', appVersion: '1.0.0' }));
    expect(res.status).toBe(200);
    return res.json();
  }

  /** The token a normal website email + password sign-in produces (Credentials authorize → NextAuth default token → jwt callback). */
  async function normalLoginClaims() {
    const opts = getAuthOptions('localhost:3000');
    const provider = opts.providers.find((p) => p.id === 'credentials') as unknown as {
      options: { authorize: (c: Record<string, string>, req: unknown) => Promise<{ id: unknown; email: string; name: string; image?: string; role: string }> };
    };
    const user = await provider.options.authorize({ email: 'desk@example.com', password: 'correct horse' }, {});
    const defaultToken = { name: user.name, email: user.email, picture: user.image, sub: String(user.id) };
    const token = await opts.callbacks!.jwt!({
      token: defaultToken,
      user: user as never,
      account: { provider: 'credentials', type: 'credentials', providerAccountId: String(user.id) },
      trigger: 'signIn',
    });
    return JSON.parse(JSON.stringify(token));
  }

  it('sets a NextAuth session cookie that decodes to the same claims as a website sign-in; one shot', async () => {
    const session = await desktopSignIn();
    expect((await CustomerDevice.findOne({ deviceId: session.deviceId }).lean())!.platform).toBe('desktop');

    const res = await desktopSessionRoute(new NextRequest('http://localhost:3000/api/mobile/auth/desktop-session', { method: 'POST', headers: { authorization: `Bearer ${session.accessToken}`, host: 'localhost:3000' } }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ success: true, user: { id: userId, email: 'desk@example.com', name: 'Dev Desk' } });
    const setCookie = res.headers.get('set-cookie') || '';
    expect(setCookie).toMatch(/^next-auth\.session-token=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=lax/i);
    expect(setCookie).toMatch(/Path=\//);
    expect(setCookie).not.toMatch(/Domain=/i);
    const cookie = res.cookies.get('next-auth.session-token')!;
    const expiresIn = new Date(body.expires).getTime() - Date.now();
    expect(expiresIn).toBeGreaterThan(30 * 24 * 3600_000 - 60_000);

    const decoded = await getToken({ req: new NextRequest('http://localhost:3000/', { headers: { cookie: `next-auth.session-token=${cookie.value}` } }), secret: NEXTAUTH_SECRET });
    expect(decoded).not.toBeNull();
    const { iat, exp, jti, ...claims } = decoded as Record<string, unknown>;
    expect(typeof iat).toBe('number');
    expect(typeof exp).toBe('number');
    expect(typeof jti).toBe('string');
    expect(claims).toEqual(await normalLoginClaims());
    expect(claims).toMatchObject({ id: userId, sub: userId, role: 'customer', email: 'desk@example.com', image: 'https://cdn.example.com/desk.png' });

    // one shot: the desktop device is signed out, so neither the token nor the refresh token works again
    const again = await desktopSessionRoute(new NextRequest('http://localhost:3000/api/mobile/auth/desktop-session', { method: 'POST', headers: { authorization: `Bearer ${session.accessToken}` } }));
    expect(again.status).toBe(401);
    const refresh = await customerRefreshRoute(json('/api/customer/device-auth/refresh', { refreshToken: session.refreshToken }));
    expect(refresh.status).toBe(401);
    // the app's follow-up logout is harmless
    const logout = await customerLogoutRoute(json('/api/customer/device-auth/logout', { refreshToken: session.refreshToken }));
    expect([200, 401]).toContain(logout.status);
  });

  it('uses the __Secure- cookie and COOKIE_DOMAIN like the website on https production hosts', async () => {
    const session = await desktopSignIn();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXTAUTH_URL', 'https://www.funprinting.store');
    vi.stubEnv('COOKIE_DOMAIN', '.funprinting.store');
    const res = await desktopSessionRoute(
      new NextRequest('https://www.funprinting.store/api/mobile/auth/desktop-session', { method: 'POST', headers: { authorization: `Bearer ${session.accessToken}`, host: 'www.funprinting.store' } })
    );
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('set-cookie') || '';
    expect(setCookie).toMatch(/^__Secure-next-auth\.session-token=/);
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/Domain=\.funprinting\.store/i);
    const value = res.cookies.get('__Secure-next-auth.session-token')!.value;
    const decoded = await getToken({
      req: new NextRequest('https://www.funprinting.store/', { headers: { cookie: `__Secure-next-auth.session-token=${value}` } }),
      secret: NEXTAUTH_SECRET,
      secureCookie: true,
    });
    expect(decoded).toMatchObject({ id: userId, role: 'customer' });
  });

  it('refuses partner tokens, phone-app customer tokens and garbage', async () => {
    const partnerToken = jwt.sign({ sub: userId, partnerId: 'p1', did: 'dev_1', role: 'partner', typ: 'partner_access' }, PARTNER_SECRET, { expiresIn: 900 });
    const legacy = jwt.sign({ sub: userId, partnerId: 'p1', role: 'partner' }, NEXTAUTH_SECRET, { expiresIn: 900 });
    const forged = jwt.sign({ sub: userId, did: 'cdev_x', email: 'desk@example.com', typ: 'customer_access' }, 'wrong-secret-wrong-secret-wrong-secret', { expiresIn: 900, audience: 'funprinting-customer-app' });
    for (const token of [partnerToken, legacy, forged, 'not-a-jwt']) {
      const res = await desktopSessionRoute(new NextRequest('http://localhost:3000/api/mobile/auth/desktop-session', { method: 'POST', headers: { authorization: `Bearer ${token}` } }));
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ code: 'invalid_token' });
      expect(res.headers.get('set-cookie')).toBeNull();
    }
    const noAuth = await desktopSessionRoute(new NextRequest('http://localhost:3000/api/mobile/auth/desktop-session', { method: 'POST' }));
    expect(noAuth.status).toBe(401);

    // a customer token from the phone app (platform android) cannot open a website session
    const code = await sendAppCode('desk@example.com');
    const phone = await (await verifyOtpRoute(json('/api/mobile/auth/verify-otp', { email: 'desk@example.com', otp: code, app: 'customer', platform: 'android' }))).json();
    const res = await desktopSessionRoute(new NextRequest('http://localhost:3000/api/mobile/auth/desktop-session', { method: 'POST', headers: { authorization: `Bearer ${phone.accessToken}` } }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'not_desktop' });
    expect(res.headers.get('set-cookie')).toBeNull();
  });
});
