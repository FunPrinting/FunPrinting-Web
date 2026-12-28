import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ session: null as null | { user: { id: string; email: string; name?: string } } }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => mocks.session) }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/wssClient', () => ({ disconnectDevice: vi.fn(async () => ({ ok: true, delivered: 0 })) }));

import { challengeFor as customerChallenge, clearCustomerDeviceCache, exchangeCustomerCode, issueCustomerAuthCode } from '@/lib/customerAuth/service';
import { challengeFor as partnerChallenge, exchangeCode, issueAuthCode, revokeDevice } from '@/lib/partnerAuth/service';
import { isExpoPushToken } from '@/lib/push/tokens';
import { DELETE as customerDelete, POST as customerPost } from '@/app/api/customer/push-token/route';
import { DELETE as partnerDelete, POST as partnerPost } from '@/app/api/partner/push-token/route';
import { POST as logoutRoute } from '@/app/api/customer/device-auth/logout/route';
import CustomerDevice from '@/models/CustomerDevice';
import PartnerDevice from '@/models/PartnerDevice';
import Partner from '@/models/Partner';
import User from '@/models/User';

const TOKEN = 'ExponentPushToken[abcdefghijklmnopqrstuv]';
const TOKEN2 = 'ExpoPushToken[zyxwvutsrqponmlkjihgfe]';
let mongo: MongoMemoryServer;
let userId = '';
let partnerId = '';
const partnerUserId = '64b7f0c2a1e4d5f6a7b8c9d0';

const verifier = () => crypto.randomBytes(32).toString('base64url');
const call = (url: string, method: string, token?: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

async function customerSignIn(uid = userId) {
  const v = verifier();
  const code = await issueCustomerAuthCode({ userId: uid, challenge: customerChallenge(v), redirectUri: 'funprinting://callback' });
  return exchangeCustomerCode({ code, verifier: v, deviceName: 'Pixel', platform: 'android' });
}
async function partnerSignIn() {
  const v = verifier();
  const code = await issueAuthCode({ partnerId, userId: partnerUserId, challenge: partnerChallenge(v), callback: 'funprintingpartner://callback' });
  return exchangeCode({ code, verifier: v, deviceName: 'Shop phone', platform: 'mobile', appVersion: '1.0.30' });
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('pushtokens');
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  vi.stubEnv('CUSTOMER_JWT_SECRET', 'c'.repeat(40));
  vi.stubEnv('PARTNER_JWT_SECRET', 'p'.repeat(40));
  vi.stubEnv('NEXTAUTH_SECRET', 'n'.repeat(32));
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  clearCustomerDeviceCache();
  mocks.session = null;
  userId = String((await User.create({ name: 'Asha', email: 'asha@example.com', provider: 'email', emailVerified: true }))._id);
  partnerId = String((await Partner.create({ userId: partnerUserId, businessName: 'Campus Prints', isActive: true, location: { type: 'Point', coordinates: [77, 28] } }))._id);
});

describe('token format', () => {
  it('accepts Expo tokens only', () => {
    expect(isExpoPushToken(TOKEN)).toBe(true);
    expect(isExpoPushToken(TOKEN2)).toBe(true);
    for (const bad of ['', 'ExponentPushToken[]', 'ExponentPushToken[abc', 'fcm:abcdef', 'ExponentPushToken[a b]', `ExponentPushToken[${'a'.repeat(300)}]`, 42, null]) {
      expect(isExpoPushToken(bad)).toBe(false);
    }
  });
});

describe('POST/DELETE /api/customer/push-token', () => {
  it('saves the token on the device in the access token and clears it on DELETE', async () => {
    const pair = await customerSignIn();
    const res = await customerPost(call('/api/customer/push-token', 'POST', pair.accessToken, { token: TOKEN, platform: 'ios' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(await CustomerDevice.findOne({ deviceId: pair.deviceId }).lean()).toMatchObject({ expoPushToken: TOKEN, pushPlatform: 'ios' });

    const del = await customerDelete(call('/api/customer/push-token', 'DELETE', pair.accessToken));
    expect(del.status).toBe(200);
    const device = await CustomerDevice.findOne({ deviceId: pair.deviceId }).lean();
    expect(device?.expoPushToken).toBeUndefined();
    expect(device?.pushPlatform).toBeUndefined();
  });

  it('validates the body', async () => {
    const pair = await customerSignIn();
    for (const body of [{}, { token: 'nope', platform: 'ios' }, { token: TOKEN }, { token: TOKEN, platform: 'web' }, null]) {
      const res = await customerPost(call('/api/customer/push-token', 'POST', pair.accessToken, body));
      expect(res.status).toBe(400);
    }
    expect((await CustomerDevice.findOne({ deviceId: pair.deviceId }).lean())?.expoPushToken).toBeUndefined();
  });

  it('needs the customer app: no token → 401, web session → 403, partner token → 401', async () => {
    expect((await customerPost(call('/api/customer/push-token', 'POST', undefined, { token: TOKEN, platform: 'ios' }))).status).toBe(401);
    mocks.session = { user: { id: userId, email: 'asha@example.com' } };
    expect((await customerPost(call('/api/customer/push-token', 'POST', undefined, { token: TOKEN, platform: 'ios' }))).status).toBe(403);
    const partner = await partnerSignIn();
    expect((await customerPost(call('/api/customer/push-token', 'POST', partner.accessToken, { token: TOKEN, platform: 'ios' }))).status).toBe(401);
    const forged = jwt.sign({ sub: userId, did: 'cdev_x', email: 'asha@example.com', typ: 'customer_access' }, 'wrong'.repeat(10), { audience: 'funprinting-customer-app', expiresIn: 900 });
    expect((await customerPost(call('/api/customer/push-token', 'POST', forged, { token: TOKEN, platform: 'ios' }))).status).toBe(401);
  });

  it('a token belongs to one device: registering it on another sign-in moves it', async () => {
    const otherId = String((await User.create({ name: 'Ravi', email: 'ravi@example.com', provider: 'email', emailVerified: true }))._id);
    const first = await customerSignIn();
    const second = await customerSignIn(otherId);
    await customerPost(call('/api/customer/push-token', 'POST', first.accessToken, { token: TOKEN, platform: 'android' }));
    await customerPost(call('/api/customer/push-token', 'POST', second.accessToken, { token: TOKEN, platform: 'android' }));
    expect((await CustomerDevice.findOne({ deviceId: first.deviceId }).lean())?.expoPushToken).toBeUndefined();
    expect((await CustomerDevice.findOne({ deviceId: second.deviceId }).lean())?.expoPushToken).toBe(TOKEN);
    // DELETE only touches the caller's own device
    await customerDelete(call('/api/customer/push-token', 'DELETE', first.accessToken));
    expect((await CustomerDevice.findOne({ deviceId: second.deviceId }).lean())?.expoPushToken).toBe(TOKEN);
  });

  it('logout clears the token', async () => {
    const pair = await customerSignIn();
    await customerPost(call('/api/customer/push-token', 'POST', pair.accessToken, { token: TOKEN, platform: 'ios' }));
    const out = await logoutRoute(call('/api/customer/device-auth/logout', 'POST', pair.accessToken));
    expect(out.status).toBe(200);
    const device = await CustomerDevice.findOne({ deviceId: pair.deviceId }).lean();
    expect(device?.revokedAt).toBeInstanceOf(Date);
    expect(device?.expoPushToken).toBeUndefined();
    // and the signed-out app can't register again
    clearCustomerDeviceCache();
    expect((await customerPost(call('/api/customer/push-token', 'POST', pair.accessToken, { token: TOKEN, platform: 'ios' }))).status).toBe(401);
  });
});

describe('POST/DELETE /api/partner/push-token', () => {
  it('saves token and pushPrefs (default true) on the calling device', async () => {
    const pair = await partnerSignIn();
    const res = await partnerPost(call('/api/partner/push-token', 'POST', pair.accessToken, { token: TOKEN, platform: 'android' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, pushPrefs: { newOrders: true, chat: true } });

    const res2 = await partnerPost(call('/api/partner/push-token', 'POST', pair.accessToken, { token: TOKEN, platform: 'android', pushPrefs: { newOrders: false } }));
    expect((await res2.json()).pushPrefs).toEqual({ newOrders: false, chat: true });
    const res3 = await partnerPost(call('/api/partner/push-token', 'POST', pair.accessToken, { token: TOKEN, platform: 'android', pushPrefs: { chat: false } }));
    expect((await res3.json()).pushPrefs).toEqual({ newOrders: false, chat: false });
    expect(await PartnerDevice.findOne({ deviceId: pair.deviceId }).lean()).toMatchObject({ expoPushToken: TOKEN, pushPlatform: 'android', pushPrefs: { newOrders: false, chat: false } });

    const del = await partnerDelete(call('/api/partner/push-token', 'DELETE', pair.accessToken));
    expect(del.status).toBe(200);
    const device = await PartnerDevice.findOne({ deviceId: pair.deviceId }).lean();
    expect(device?.expoPushToken).toBeUndefined();
    expect(device?.pushPrefs).toMatchObject({ newOrders: false, chat: false });
  });

  it('validates the body', async () => {
    const pair = await partnerSignIn();
    for (const body of [{}, { token: 'x', platform: 'android' }, { token: TOKEN, platform: 'desktop' }, { token: TOKEN, platform: 'ios', pushPrefs: { newOrders: 'no' } }, { token: TOKEN, platform: 'ios', pushPrefs: { sound: true } }]) {
      expect((await partnerPost(call('/api/partner/push-token', 'POST', pair.accessToken, body))).status).toBe(400);
    }
  });

  it('needs a device sign-in token: none → 401, customer token → 401, legacy token without device → 403', async () => {
    expect((await partnerPost(call('/api/partner/push-token', 'POST', undefined, { token: TOKEN, platform: 'ios' }))).status).toBe(401);
    const customer = await customerSignIn();
    expect((await partnerPost(call('/api/partner/push-token', 'POST', customer.accessToken, { token: TOKEN, platform: 'ios' }))).status).toBe(401);
    const legacy = jwt.sign({ sub: partnerUserId, partnerId, role: 'partner' }, 'n'.repeat(32), { expiresIn: 900 });
    expect((await partnerPost(call('/api/partner/push-token', 'POST', legacy, { token: TOKEN, platform: 'ios' }))).status).toBe(403);
  });

  it('signing the device out clears its token', async () => {
    const pair = await partnerSignIn();
    await partnerPost(call('/api/partner/push-token', 'POST', pair.accessToken, { token: TOKEN, platform: 'ios' }));
    await revokeDevice(pair.deviceId, 'signed out from the dashboard');
    const device = await PartnerDevice.findOne({ deviceId: pair.deviceId }).lean();
    expect(device?.revokedAt).toBeInstanceOf(Date);
    expect(device?.expoPushToken).toBeUndefined();
    expect((await partnerPost(call('/api/partner/push-token', 'POST', pair.accessToken, { token: TOKEN, platform: 'ios' }))).status).toBe(401);
  });
});
