import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest, NextResponse } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  session: null as null | { user: { id: string; email: string; name?: string; role?: string } },
  createPrintCheckout: vi.fn(),
  createPresignedUpload: vi.fn(async () => ({ uploadUrl: 'https://r2.example/put', fileUrl: 'https://files.example/a.pdf', key: 'k' })),
}));
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => mocks.session) }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/wssClient', () => ({ disconnectDevice: vi.fn(async () => ({ ok: true })), notifyPartnerChat: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/ratelimit', () => ({
  checkRateLimit: vi.fn(async () => null),
  getClientIdentifier: () => '203.0.113.7',
  customerDeviceAuthRateLimit: {},
  orderCreationRateLimit: {},
  generationRateLimit: {},
  otpVerifyRateLimit: {},
}));
vi.mock('@/lib/storage', () => ({ createPresignedUpload: mocks.createPresignedUpload }));
vi.mock('@/lib/payments/checkout', async () => {
  const { z } = await import('zod');
  return { printCheckoutSchema: z.object({}).passthrough(), createPrintCheckout: mocks.createPrintCheckout };
});

import { challengeFor, clearCustomerDeviceCache, exchangeCustomerCode, issueCustomerAuthCode, refreshCustomerTokens } from '@/lib/customerAuth/service';
import { isAllowedCustomerRedirect } from '@/lib/customerAuth/redirect';
import { requirePartnerToken, requireUser, resolvePartnerRequest, type SessionUser } from '@/lib/authz';
import { parseServerEnv } from '@/lib/env';
import CustomerDevice from '@/models/CustomerDevice';
import User from '@/models/User';
import Partner from '@/models/Partner';
import { POST as codeRoute } from '@/app/api/customer/device-auth/code/route';
import { POST as tokenRoute } from '@/app/api/customer/device-auth/token/route';
import { POST as refreshRoute } from '@/app/api/customer/device-auth/refresh/route';
import { POST as logoutRoute } from '@/app/api/customer/device-auth/logout/route';
import { GET as meRoute } from '@/app/api/customer/me/route';
import { POST as presignRoute } from '@/app/api/upload-presign/route';
import { POST as checkoutRoute } from '@/app/api/checkout/route';
import { GET as orderRoute } from '@/app/api/orders/[id]/route';
import { GET as conversationsRoute } from '@/app/api/chat/conversations/route';

const CUSTOMER_SECRET = 'c'.repeat(40);
const PARTNER_SECRET = 'p'.repeat(40);
const NEXTAUTH_SECRET = 'n'.repeat(32);
let mongo: MongoMemoryServer;
let userId = '';
let otherUserId = '';

const verifier = () => crypto.randomBytes(32).toString('base64url');
const json = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${url}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const bearer = (url: string, token: string, init: { method?: string; body?: unknown } = {}) =>
  new NextRequest(`http://localhost${url}`, {
    method: init.method || 'GET',
    headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });

async function signIn(uid = userId) {
  const v = verifier();
  const code = await issueCustomerAuthCode({ userId: uid, challenge: challengeFor(v), redirectUri: 'funprinting://callback' });
  return exchangeCustomerCode({ code, verifier: v, deviceName: 'Pixel', platform: 'android', appVersion: '1.0.0' });
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('custauth');
  process.env.LOG_LEVEL = 'silent';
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
  vi.stubEnv('ADMIN_EMAILS', 'boss@example.com');
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  clearCustomerDeviceCache();
  mocks.session = null;
  mocks.createPrintCheckout.mockReset();
  userId = String((await User.create({ name: 'Asha', email: 'asha@example.com', provider: 'email', emailVerified: true }))._id);
  otherUserId = String((await User.create({ name: 'Ravi', email: 'ravi@example.com', provider: 'email', emailVerified: true, codBlocked: true }))._id);
});

describe('PKCE sign-in through the routes', () => {
  it('session → code → token → /api/customer/me with the bearer', async () => {
    mocks.session = { user: { id: userId, email: 'asha@example.com', name: 'Asha' } };
    const v = verifier();
    const codeRes = await codeRoute(
      json('/api/customer/device-auth/code', { code_challenge: challengeFor(v), code_challenge_method: 'S256', state: 'st4te', redirect_uri: 'funprinting://callback', platform: 'ios' })
    );
    expect(codeRes.status).toBe(200);
    const { code } = await codeRes.json();
    expect(typeof code).toBe('string');
    // stored hashed
    const stored = await mongoose.connection.collection('customer_auth_codes').findOne({});
    expect(stored?.codeHash).not.toBe(code);
    expect(stored?.userId).toBe(userId);

    mocks.session = null; // the app has no browser session
    const tokenRes = await tokenRoute(json('/api/customer/device-auth/token', { code, code_verifier: v, deviceName: 'iPhone', appVersion: '1.2.0' }));
    expect(tokenRes.status).toBe(200);
    expect(tokenRes.headers.get('cache-control')).toBe('no-store');
    const body = await tokenRes.json();
    expect(body).toMatchObject({ expiresIn: 900, user: { id: userId, email: 'asha@example.com', name: 'Asha' } });
    const claims = jwt.verify(body.accessToken, CUSTOMER_SECRET, { audience: 'funprinting-customer-app' }) as jwt.JwtPayload;
    expect(claims).toMatchObject({ sub: userId, did: body.deviceId, email: 'asha@example.com', typ: 'customer_access' });
    expect(claims.exp! - claims.iat!).toBe(900);

    const device = await CustomerDevice.findOne({ deviceId: body.deviceId }).lean<any>();
    expect(device).toMatchObject({ userId, name: 'iPhone', platform: 'ios', appVersion: '1.2.0' });
    expect(device.refreshTokenHash).toBe(crypto.createHash('sha256').update(body.refreshToken).digest('hex'));

    const me = await meRoute(bearer('/api/customer/me', body.accessToken));
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ id: userId, email: 'asha@example.com', name: 'Asha', codBlocked: false });
  });

  it('the code endpoint requires a web session (not a bearer) and JSON', async () => {
    const res = await codeRoute(json('/api/customer/device-auth/code', { code_challenge: challengeFor(verifier()), state: 's', redirect_uri: 'funprinting://callback' }));
    expect(res.status).toBe(401);
    mocks.session = { user: { id: userId, email: 'asha@example.com' } };
    const form = new NextRequest('http://localhost/api/customer/device-auth/code', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
    expect((await codeRoute(form)).status).toBe(415);
  });

  it('wrong verifier fails and burns the code', async () => {
    const v = verifier();
    const code = await issueCustomerAuthCode({ userId, challenge: challengeFor(v), redirectUri: 'funprinting://callback' });
    const wrong = await tokenRoute(json('/api/customer/device-auth/token', { code, code_verifier: verifier() }));
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ error: 'invalid_grant' });
    await expect(exchangeCustomerCode({ code, verifier: v })).rejects.toThrow(/invalid or has expired/);
    expect(await CustomerDevice.countDocuments()).toBe(0);
  });

  it('a code works only once', async () => {
    const v = verifier();
    const code = await issueCustomerAuthCode({ userId, challenge: challengeFor(v), redirectUri: 'funprinting://callback' });
    expect((await tokenRoute(json('/api/customer/device-auth/token', { code, code_verifier: v }))).status).toBe(200);
    const again = await tokenRoute(json('/api/customer/device-auth/token', { code, code_verifier: v }));
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ error: 'invalid_grant' });
  });

  it('an expired code is refused', async () => {
    const v = verifier();
    const code = await issueCustomerAuthCode({ userId, challenge: challengeFor(v), redirectUri: 'funprinting://callback' });
    await mongoose.connection.collection('customer_auth_codes').updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await tokenRoute(json('/api/customer/device-auth/token', { code, code_verifier: v }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'invalid_grant' });
  });

  it('a partner sign-in code cannot be redeemed here', async () => {
    const { issueAuthCode } = await import('@/lib/partnerAuth/service');
    const v = verifier();
    const code = await issueAuthCode({ partnerId: 'a'.repeat(24), userId, challenge: challengeFor(v), callback: 'funprintingpartner://callback' });
    expect((await tokenRoute(json('/api/customer/device-auth/token', { code, code_verifier: v }))).status).toBe(400);
  });
});

describe('redirect_uri', () => {
  it('only funprinting://callback in production; Expo URLs in development', () => {
    expect(isAllowedCustomerRedirect('funprinting://callback', true)).toBe(true);
    for (const bad of ['funprinting://callback/x', 'funprinting://evil', 'https://evil.example/callback', 'funprintingpartner://callback', 'exp://192.168.1.2:8081/--/callback', 'exp+funprinting://callback', '']) {
      expect(isAllowedCustomerRedirect(bad, true)).toBe(false);
    }
    expect(isAllowedCustomerRedirect('exp://192.168.1.2:8081/--/callback', false)).toBe(true);
    expect(isAllowedCustomerRedirect('exp+funprinting-customer://callback', false)).toBe(true);
    expect(isAllowedCustomerRedirect('https://evil.example/callback', false)).toBe(false);
    expect(isAllowedCustomerRedirect('exp://host/?next=https://evil', false)).toBe(false);
  });

  it('the code endpoint rejects other redirect URIs', async () => {
    mocks.session = { user: { id: userId, email: 'asha@example.com' } };
    const res = await codeRoute(json('/api/customer/device-auth/code', { code_challenge: challengeFor(verifier()), state: 's', redirect_uri: 'https://evil.example/cb' }));
    expect(res.status).toBe(400);
    expect(await mongoose.connection.collection('customer_auth_codes').countDocuments()).toBe(0);
  });

  it('the code endpoint rejects a bad challenge or method', async () => {
    mocks.session = { user: { id: userId, email: 'asha@example.com' } };
    expect((await codeRoute(json('/api/customer/device-auth/code', { code_challenge: 'short', state: 's', redirect_uri: 'funprinting://callback' }))).status).toBe(400);
    expect(
      (await codeRoute(json('/api/customer/device-auth/code', { code_challenge: challengeFor(verifier()), code_challenge_method: 'plain', state: 's', redirect_uri: 'funprinting://callback' }))).status
    ).toBe(400);
  });
});

describe('refresh rotation', () => {
  it('rotates; a retry within 60 s is told to retry; reuse after the grace revokes the device', async () => {
    const first = await signIn();
    const res = await refreshRoute(json('/api/customer/device-auth/refresh', { refreshToken: first.refreshToken }));
    expect(res.status).toBe(200);
    const second = await res.json();
    expect(second).toMatchObject({ expiresIn: 900, deviceId: first.deviceId, user: { id: userId } });
    expect(second.refreshToken).not.toBe(first.refreshToken);

    const retry = await refreshRoute(json('/api/customer/device-auth/refresh', { refreshToken: first.refreshToken }));
    expect(retry.status).toBe(409);
    expect(await retry.json()).toMatchObject({ error: 'refresh_in_progress' });
    expect((await CustomerDevice.findOne({ deviceId: first.deviceId }).lean<any>()).revokedAt).toBeUndefined();

    await CustomerDevice.updateOne({ deviceId: first.deviceId }, { $set: { rotatedAt: new Date(Date.now() - 120_000) } });
    const reuse = await refreshRoute(json('/api/customer/device-auth/refresh', { refreshToken: first.refreshToken }));
    expect(reuse.status).toBe(401);
    const device = await CustomerDevice.findOne({ deviceId: first.deviceId }).lean<any>();
    expect(device.revokedReason).toMatch(/reused/);
    // The newest token and the access token stop working too
    await expect(refreshCustomerTokens(second.refreshToken)).rejects.toThrow(/sign in again/);
    expect(((await requireUser(bearer('/x', second.accessToken))) as NextResponse).status).toBe(401);
  });

  it('a malformed refresh token is a 400', async () => {
    expect((await refreshRoute(json('/api/customer/device-auth/refresh', { refreshToken: 'x' }))).status).toBe(400);
  });
});

describe('logout', () => {
  it('revokes the device: access token and refresh token stop working', async () => {
    const pair = await signIn();
    expect(await requireUser(bearer('/x', pair.accessToken))).toMatchObject({ id: userId }); // also primes the cache
    const res = await logoutRoute(bearer('/api/customer/device-auth/logout', pair.accessToken, { method: 'POST' }));
    expect(res.status).toBe(200);
    expect((await CustomerDevice.findOne({ deviceId: pair.deviceId }).lean<any>()).revokedAt).toBeInstanceOf(Date);
    expect(((await requireUser(bearer('/x', pair.accessToken))) as NextResponse).status).toBe(401);
    await expect(refreshCustomerTokens(pair.refreshToken)).rejects.toThrow(/sign in again/);
  });

  it('works with the refresh token when the access token has expired', async () => {
    const pair = await signIn();
    const res = await logoutRoute(json('/api/customer/device-auth/logout', { refreshToken: pair.refreshToken }));
    expect(res.status).toBe(200);
    expect((await CustomerDevice.findOne({ deviceId: pair.deviceId }).lean<any>()).revokedAt).toBeInstanceOf(Date);
  });

  it('without credentials is a 401', async () => {
    expect((await logoutRoute(json('/api/customer/device-auth/logout', {}))).status).toBe(401);
  });
});

describe('token separation', () => {
  it('requireUser accepts the customer token and returns the user, never as admin', async () => {
    await User.updateOne({ _id: userId }, { email: 'boss@example.com' }); // allowlisted admin email
    const pair = await signIn();
    const user = (await requireUser(bearer('/x', pair.accessToken))) as SessionUser;
    expect(user).toMatchObject({ id: userId, email: 'boss@example.com', role: 'customer', authMethod: 'customer_app', deviceId: pair.deviceId });
    const { isAdminSession } = await import('@/lib/authz');
    expect(isAdminSession(user)).toBe(false);
  });

  it('requireUser rejects partner tokens and does not fall back to the session', async () => {
    mocks.session = { user: { id: userId, email: 'asha@example.com' } };
    const partnerAccess = jwt.sign({ sub: userId, partnerId: 'a'.repeat(24), did: 'dev_x', role: 'partner', typ: 'partner_access' }, PARTNER_SECRET, { expiresIn: 900 });
    const legacy = jwt.sign({ sub: userId, partnerId: 'a'.repeat(24), role: 'partner' }, NEXTAUTH_SECRET, { expiresIn: 900 });
    for (const t of [partnerAccess, legacy]) {
      expect(((await requireUser(bearer('/x', t))) as NextResponse).status).toBe(401);
    }
  });

  it('requireUser rejects forged, wrong-audience and expired customer tokens', async () => {
    const pair = await signIn();
    const base = { sub: userId, did: pair.deviceId, email: 'asha@example.com', typ: 'customer_access' };
    const forged = [
      jwt.sign(base, PARTNER_SECRET, { expiresIn: 900, audience: 'funprinting-customer-app' }),
      jwt.sign(base, NEXTAUTH_SECRET, { expiresIn: 900, audience: 'funprinting-customer-app' }),
      jwt.sign(base, CUSTOMER_SECRET, { expiresIn: 900, audience: 'something-else' }),
      jwt.sign(base, CUSTOMER_SECRET, { expiresIn: 900 }),
      jwt.sign({ ...base, typ: 'partner_access' }, CUSTOMER_SECRET, { expiresIn: 900, audience: 'funprinting-customer-app' }),
      jwt.sign({ ...base, exp: Math.floor(Date.now() / 1000) - 10 }, CUSTOMER_SECRET, { audience: 'funprinting-customer-app' }),
      jwt.sign({ ...base, did: 'cdev_unknown' }, CUSTOMER_SECRET, { expiresIn: 900, audience: 'funprinting-customer-app' }),
      jwt.sign({ ...base, sub: otherUserId }, CUSTOMER_SECRET, { expiresIn: 900, audience: 'funprinting-customer-app' }), // device belongs to someone else
    ];
    for (const t of forged) expect(((await requireUser(bearer('/x', t))) as NextResponse).status).toBe(401);
  });

  it('partner auth rejects customer tokens', async () => {
    await Partner.create({ userId, businessName: 'Shop', isActive: true, location: { type: 'Point', coordinates: [77, 28] } });
    const pair = await signIn();
    expect((requirePartnerToken(bearer('/api/partner/orders', pair.accessToken)) as NextResponse).status).toBe(401);
    expect(((await resolvePartnerRequest(bearer('/api/partner/orders', pair.accessToken))) as NextResponse).status).toBe(401);
    // Even if someone configured the same secret for both (refused anyway, see below)
    const sameKey = jwt.sign({ sub: userId, did: pair.deviceId, email: 'asha@example.com', typ: 'customer_access', role: 'partner', partnerId: 'a'.repeat(24) }, NEXTAUTH_SECRET, { expiresIn: 900 });
    expect((requirePartnerToken(bearer('/api/partner/orders', sameKey)) as NextResponse).status).toBe(401);
  });
});

describe('CUSTOMER_JWT_SECRET', () => {
  it('missing: sign-in endpoints and bearer requests fail with a clear server error', async () => {
    const pair = await signIn();
    vi.stubEnv('CUSTOMER_JWT_SECRET', '');
    mocks.session = { user: { id: userId, email: 'asha@example.com' } };
    const codeRes = await codeRoute(json('/api/customer/device-auth/code', { code_challenge: challengeFor(verifier()), state: 's', redirect_uri: 'funprinting://callback' }));
    expect(codeRes.status).toBe(500);
    expect(await codeRes.json()).toEqual({ error: 'server_error', error_description: 'Customer app sign-in is not configured on the server' });
    const tokenRes = await tokenRoute(json('/api/customer/device-auth/token', { code: 'x'.repeat(32), code_verifier: verifier() }));
    expect(tokenRes.status).toBe(500);
    expect((await refreshRoute(json('/api/customer/device-auth/refresh', { refreshToken: pair.refreshToken }))).status).toBe(500);
    expect(((await requireUser(bearer('/x', pair.accessToken))) as NextResponse).status).toBe(500);
  });

  it('equal to the partner or NextAuth secret is refused too', async () => {
    const pair = await signIn();
    vi.stubEnv('CUSTOMER_JWT_SECRET', PARTNER_SECRET);
    expect(((await requireUser(bearer('/x', pair.accessToken))) as NextResponse).status).toBe(500);
    vi.stubEnv('CUSTOMER_JWT_SECRET', NEXTAUTH_SECRET.padEnd(32, 'n'));
    expect(((await requireUser(bearer('/x', pair.accessToken))) as NextResponse).status).toBe(500);
  });

  it('the env schema checks length and distinctness', () => {
    const base = { MONGODB_URI: 'mongodb://x', NEXTAUTH_SECRET, RAZORPAY_KEY_ID: 'k', RAZORPAY_KEY_SECRET: 's', PARTNER_JWT_SECRET: PARTNER_SECRET };
    expect(parseServerEnv({ ...base, CUSTOMER_JWT_SECRET: CUSTOMER_SECRET }).CUSTOMER_JWT_SECRET).toBe(CUSTOMER_SECRET);
    expect(parseServerEnv({ ...base, CUSTOMER_JWT_SECRET: '' }).CUSTOMER_JWT_SECRET).toBeUndefined();
    expect(() => parseServerEnv({ ...base, CUSTOMER_JWT_SECRET: 'short' })).toThrow(/CUSTOMER_JWT_SECRET must be at least 32/);
    expect(() => parseServerEnv({ ...base, CUSTOMER_JWT_SECRET: PARTNER_SECRET })).toThrow(/CUSTOMER_JWT_SECRET must differ/);
  });
});

describe('customer routes accept the bearer token', () => {
  it('upload-presign', async () => {
    const pair = await signIn();
    const res = await presignRoute(bearer('/api/upload-presign', pair.accessToken, { method: 'POST', body: { fileName: 'a.pdf', contentType: 'application/pdf', fileSize: 1000 } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, supported: true });
    const anon = await presignRoute(json('/api/upload-presign', { fileName: 'a.pdf', contentType: 'application/pdf', fileSize: 1000 }));
    expect(anon.status).toBe(401);
  });

  it('checkout uses the token\'s user', async () => {
    const pair = await signIn();
    mocks.createPrintCheckout.mockResolvedValue({ referenceId: 'PAY1', paymentUrl: 'https://rzp.example/x', orderId: 'ORD1', amounts: { total: 100 } });
    const res = await checkoutRoute(bearer('/api/checkout', pair.accessToken, { method: 'POST', body: {} }));
    expect(res.status).toBe(200);
    expect(mocks.createPrintCheckout.mock.calls[0][0]).toMatchObject({ id: userId, email: 'asha@example.com', authMethod: 'customer_app' });
  });

  it('orders/[id]: only the token\'s user sees the order', async () => {
    const mine = await signIn();
    const theirs = await signIn(otherUserId);
    await mongoose.connection.collection('orders').insertOne({ orderId: 'ORD100', userId, customerInfo: { email: 'asha@example.com', name: 'Asha' }, status: 'pending' });
    const params = { params: Promise.resolve({ id: 'ORD100' }) };
    const ok = await orderRoute(bearer('/api/orders/ORD100', mine.accessToken), params);
    expect(ok.status).toBe(200);
    expect((await ok.json()).order.orderId).toBe('ORD100');
    const denied = await orderRoute(bearer('/api/orders/ORD100', theirs.accessToken), { params: Promise.resolve({ id: 'ORD100' }) });
    expect(denied.status).toBe(404);
  });

  it('chat conversations list only the token user\'s conversations', async () => {
    const pair = await signIn();
    const now = new Date();
    await mongoose.connection.collection('conversations').insertMany([
      { conversationId: 'chat_a', key: 'order:ORD1', partnerId: 'p1', customerEmail: 'asha@example.com', lastMessageAt: now, unreadCustomer: 2 },
      { conversationId: 'chat_b', key: 'order:ORD2', partnerId: 'p1', customerEmail: 'ravi@example.com', lastMessageAt: now, unreadCustomer: 1 },
    ]);
    const res = await conversationsRoute(bearer('/api/chat/conversations', pair.accessToken));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ role: 'customer', unreadTotal: 2 });
    expect(body.conversations.map((c: { conversationId: string }) => c.conversationId)).toEqual(['chat_a']);
  });
});
