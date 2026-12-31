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
vi.mock('@/lib/jobs/emails', () => ({
  sendPartnerApplicationEmail: vi.fn(async () => undefined),
  sendTeamInviteEmail: vi.fn(async () => undefined),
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
  accountDeleteRateLimit: {},
}));

import User from '@/models/User';
import Partner from '@/models/Partner';
import Shop from '@/models/Shop';
import Order from '@/models/Order';
import Payment from '@/models/Payment';
import Conversation from '@/models/Conversation';
import ChatMessage from '@/models/ChatMessage';
import CustomerDevice from '@/models/CustomerDevice';
import PartnerDevice from '@/models/PartnerDevice';
import { POST as sendOtpRoute } from '@/app/api/auth/send-otp/route';
import { POST as verifyOtpRoute } from '@/app/api/mobile/auth/verify-otp/route';
import { POST as deleteAccountRoute } from '@/app/api/account/delete/route';
import { POST as deleteShopRoute } from '@/app/api/partner/delete/route';
import { POST as addTeam } from '@/app/api/partner/team/route';
import { POST as acceptInviteRoute } from '@/app/api/partner/invites/accept/route';
import { GET as getProfile } from '@/app/api/partner/profile/route';
import { POST as registerRoute } from '@/app/api/partner/register/route';
import { GET as getShopByCode } from '@/app/api/shops/[code]/route';
import { PATCH as adminPatchPartner } from '@/app/api/admin/partners/[id]/route';
import { issueCustomerSession, clearCustomerDeviceCache } from '@/lib/customerAuth/service';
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

let seq = 0;
async function insertOrder(fields: Record<string, unknown>) {
  seq += 1;
  await Order.collection.insertOne({
    orderId: `ORD-T${seq}`,
    orderType: 'file',
    amount: 120,
    paymentStatus: 'completed',
    orderStatus: 'completed',
    status: 'completed',
    printingOptions: { pageSize: 'A4', color: 'bw', sided: 'single', copies: 1 },
    deliveryOption: { type: 'delivery', address: '12 MG Road', city: 'Delhi', state: 'Delhi', pinCode: '110001', recipientName: 'Asha', recipientPhone: '9876543210' },
    createdAt: new Date(),
    updatedAt: new Date(),
    ...fields,
  });
  return `ORD-T${seq}`;
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('account-delete');
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
  await Promise.all([Partner.syncIndexes(), User.syncIndexes()]);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  vi.stubEnv('PARTNER_JWT_SECRET', 'p'.repeat(40));
  vi.stubEnv('NEXTAUTH_SECRET', 'n'.repeat(32));
  vi.stubEnv('CUSTOMER_JWT_SECRET', 'c'.repeat(40));
  vi.stubEnv('OTP_PEPPER', 'o'.repeat(40));
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://fake-upstash.test');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token');
  vi.stubEnv('MIN_DESKTOP_APP_VERSION', '');
  vi.stubEnv('MIN_MOBILE_APP_VERSION', '');
  fakeUpstashData().clear();
  clearCustomerDeviceCache();
  mocks.session = null;
  mocks.sentMail.length = 0;
  await Promise.all([
    User.deleteMany({}), Partner.deleteMany({}), Shop.deleteMany({}), Order.deleteMany({}), Payment.deleteMany({}),
    Conversation.deleteMany({}), ChatMessage.deleteMany({}), CustomerDevice.deleteMany({}), PartnerDevice.deleteMany({}),
  ]);
});

async function customer(email = 'asha@example.com') {
  const u = await User.create({ name: 'Asha', email, phone: '9876543210', provider: 'email', emailVerified: true, upiId: 'asha@okaxis' });
  return String(u._id);
}

async function shopOwner() {
  const u = await User.create({ name: 'Ravi', email: 'owner@example.com', provider: 'email', emailVerified: true });
  const p = await Partner.create({
    userId: String(u._id), businessName: 'Ravi Prints', ownerName: 'Ravi Kumar', phoneNumbers: ['9811111111'],
    address: { street: 'Shop 4', city: 'Delhi', state: 'Delhi', zipCode: '110001' },
    isActive: true, isOnline: true, location: { type: 'Point', coordinates: [77.2, 28.6] },
  });
  const [shop] = await getShopsForPartner(String(p._id), { includeInactive: true });
  const session = await (await appSignIn('owner@example.com')).json();
  return { userId: String(u._id), partnerId: String(p._id), code: shop.code, token: session.accessToken as string, refreshToken: session.refreshToken as string };
}

describe('POST /api/account/delete (customer)', () => {
  it('requires sign-in and confirm: DELETE', async () => {
    const anon = await deleteAccountRoute(req('/api/account/delete', 'POST', { confirm: 'DELETE' }));
    expect(anon.status).toBe(401);
    expect(await anon.json()).toMatchObject({ success: false, code: 'unauthorized' });

    const id = await customer();
    mocks.session = { user: { id, email: 'asha@example.com' } };
    for (const body of [{}, { confirm: 'delete' }, { confirm: 'yes' }]) {
      const res = await deleteAccountRoute(req('/api/account/delete', 'POST', body));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ success: false, code: 'confirm_required' });
    }
    expect(await User.exists({ _id: id })).toBeTruthy();
  });

  it('deletes the user, anonymises orders and payments, deletes chats, ends app sessions', async () => {
    const id = await customer();
    const orderId = await insertOrder({ userId: id, customerInfo: { name: 'Asha', phone: '9876543210', email: 'asha@example.com' }, contactEmail: 'asha.alt@example.com', partnerId: 'p1' });
    const legacy = await insertOrder({ customerInfo: { name: 'Asha', phone: '9876543210', email: 'asha@example.com' } });
    const unpaid = await insertOrder({ userId: id, status: 'pending_payment', paymentStatus: 'pending', customerInfo: { name: 'Asha', phone: '1', email: 'asha@example.com' } });
    await Payment.collection.insertOne({ referenceId: 'ref1', purpose: 'print_order', status: 'paid', userId: id, userEmail: 'asha@example.com', amounts: { subtotal: 100, fee: 2, total: 10200 }, expiresAt: new Date() });
    await Conversation.create({ conversationId: 'c1', key: 'k1', partnerId: 'p1', partnerName: 'Shop', customerEmail: 'asha@example.com', customerName: 'Asha' });
    await ChatMessage.create({ conversationId: 'c1', senderType: 'customer', senderId: id, senderName: 'Asha', body: 'hi' });
    const app = await issueCustomerSession({ userId: id, platform: 'android' });

    const res = await deleteAccountRoute(req('/api/account/delete', 'POST', { confirm: 'DELETE' }, { authorization: `Bearer ${app.accessToken}` }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });

    expect(await User.exists({ _id: id })).toBeNull();
    expect(await User.exists({ email: 'asha@example.com' })).toBeNull();
    const o = await Order.findOne({ orderId }).lean<Record<string, any>>();
    expect(o).toMatchObject({ amount: 120, status: 'completed', partnerId: 'p1', deletedUser: true, customerInfo: { name: 'Deleted user' } });
    expect(o!.customerInfo.email).toMatch(/@deleted\.invalid$/);
    expect(o!.customerInfo.phone).not.toBe('9876543210');
    expect(o!.userId).toBeUndefined();
    expect(o!.contactEmail).toBeUndefined();
    expect(o!.deliveryOption.address).toBeUndefined();
    expect(o!.deliveryOption.recipientPhone).toBeUndefined();
    expect(o!.deliveryOption.city).toBe('Delhi');
    expect((await Order.findOne({ orderId: legacy }).lean<Record<string, any>>())!.customerInfo.name).toBe('Deleted user');
    expect((await Order.findOne({ orderId: unpaid }).lean<Record<string, any>>())!.status).toBe('cancelled');
    expect(JSON.stringify(await Order.find({}).lean())).not.toContain('asha');
    const pay = await Payment.findOne({ referenceId: 'ref1' }).lean<Record<string, any>>();
    expect(pay!.userEmail).toMatch(/@deleted\.invalid$/);
    expect(pay!.userId).toBeUndefined();
    expect(await Conversation.countDocuments({})).toBe(0);
    expect(await ChatMessage.countDocuments({})).toBe(0);
    expect(await CustomerDevice.countDocuments({ userId: id })).toBe(0);

    // The app's access token no longer works
    clearCustomerDeviceCache();
    const again = await deleteAccountRoute(req('/api/account/delete', 'POST', { confirm: 'DELETE' }, { authorization: `Bearer ${app.accessToken}` }));
    expect(again.status).toBe(401);
  });

  it('409 orders_in_progress while a paid order is not finished', async () => {
    const id = await customer();
    await insertOrder({ userId: id, status: 'printing', customerInfo: { name: 'Asha', phone: '1', email: 'asha@example.com' } });
    mocks.session = { user: { id, email: 'asha@example.com' } };
    const res = await deleteAccountRoute(req('/api/account/delete', 'POST', { confirm: 'DELETE' }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({ success: false, code: 'orders_in_progress' });
    expect(body.error).toMatch(/in progress/);
    expect(await User.exists({ _id: id })).toBeTruthy();
  });
});

describe('POST /api/partner/delete', () => {
  it('owner deletes the shop: QR gone, devices revoked, user stays and can register again', async () => {
    const owner = await shopOwner();
    expect((await getShopByCode(req(`/api/shops/${owner.code}`, 'GET'), { params: Promise.resolve({ code: owner.code }) })).status).toBe(200);

    const wrong = await deleteShopRoute(req('/api/partner/delete', 'POST', { confirm: 'Other Prints' }, bearer(owner.token)));
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ code: 'confirm_mismatch' });

    const res = await deleteShopRoute(req('/api/partner/delete', 'POST', { confirm: '  ravi prints ' }, bearer(owner.token)));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });

    const p = await Partner.findById(owner.partnerId).lean<Record<string, any>>();
    expect(p).toMatchObject({ isActive: false, isOnline: false, businessName: 'Ravi Prints', userId: `deleted:${owner.partnerId}`, phoneNumbers: [] });
    expect(p!.deletedAt).toBeInstanceOf(Date);
    expect(p!.ownerName).toBeUndefined();
    expect(await Shop.countDocuments({ partnerId: owner.partnerId, isActive: true })).toBe(0);
    expect((await getShopByCode(req(`/api/shops/${owner.code}`, 'GET'), { params: Promise.resolve({ code: owner.code }) })).status).toBe(404);
    expect(await PartnerDevice.countDocuments({ partnerId: owner.partnerId })).toBe(0);
    expect((await getProfile(req('/api/partner/profile', 'GET', undefined, bearer(owner.token)))).status).toBe(401);
    await expect(refreshTokens(owner.refreshToken)).rejects.toThrow();
    expect(await User.exists({ _id: owner.userId })).toBeTruthy();

    // An admin cannot bring it back
    mocks.session = { user: { id: 'admin', email: 'admin@example.com' } };
    vi.stubEnv('ADMIN_EMAILS', 'admin@example.com');
    const revive = await adminPatchPartner(req(`/api/admin/partners/${owner.partnerId}`, 'PATCH', { isActive: true }), { params: Promise.resolve({ id: owner.partnerId }) });
    expect(revive.status).toBe(409);

    // The same user can register a new shop
    mocks.session = { user: { id: owner.userId, email: 'owner@example.com' } };
    const reg = await registerRoute(req('/api/partner/register', 'POST', {
      shopName: 'Ravi Prints Two', ownerName: 'Ravi Kumar', phone: '+91 98765 43210',
      address: { line1: 'Shop 5', city: 'Delhi', state: 'Delhi', pincode: '110001' },
    }));
    expect(reg.status).toBe(201);
    expect(await Partner.countDocuments({ userId: owner.userId })).toBe(1);
  });

  it('409 when the shop has orders in progress', async () => {
    const owner = await shopOwner();
    await insertOrder({ partnerId: owner.partnerId, status: 'ready_for_pickup', customerInfo: { name: 'X', phone: '1', email: 'x@example.com' } });
    const res = await deleteShopRoute(req('/api/partner/delete', 'POST', { confirm: 'Ravi Prints' }, bearer(owner.token)));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'orders_in_progress' });
    expect((await Partner.findById(owner.partnerId).lean<Record<string, any>>())!.isActive).toBe(true);
  });

  it('a member cannot delete the shop but can delete their own account (removed from the team)', async () => {
    const owner = await shopOwner();
    await addTeam(req('/api/partner/team', 'POST', { email: 'helper@example.com' }, bearer(owner.token)));
    // Joins by accepting the invitation offered at sign-in (docs/PARTNER_TEAM.md)
    const offer = await (await appSignIn('helper@example.com')).json();
    const member = (await (await acceptInviteRoute(req('/api/partner/invites/accept', 'POST', { id: offer.invites[0].id }, { authorization: `Bearer ${offer.onboardingToken}` }))).json()).session;
    const res = await deleteShopRoute(req('/api/partner/delete', 'POST', { confirm: 'Ravi Prints' }, bearer(member.accessToken)));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ success: false, code: 'owner_only' });

    const helperId = String((await User.findOne({ email: 'helper@example.com' }).lean<{ _id: unknown }>())!._id);
    expect(await PartnerDevice.countDocuments({ userId: helperId })).toBe(1);
    const del = await deleteAccountRoute(req('/api/account/delete', 'POST', { confirm: 'DELETE' }, bearer(member.accessToken)));
    expect(del.status).toBe(200);
    expect(await User.exists({ email: 'helper@example.com' })).toBeNull();
    const p = await Partner.findById(owner.partnerId).lean<Record<string, any>>();
    expect(p!.team ?? []).toEqual([]);
    expect(p!.isActive).toBe(true);
    expect(await PartnerDevice.countDocuments({ userId: helperId })).toBe(0);
    expect((await getProfile(req('/api/partner/profile', 'GET', undefined, bearer(member.accessToken)))).status).toBe(401);
    expect((await getProfile(req('/api/partner/profile', 'GET', undefined, bearer(owner.token)))).status).toBe(200);
  });

  it('owner deletes the whole account: the shop is deleted too', async () => {
    const owner = await shopOwner();
    const res = await deleteAccountRoute(req('/api/account/delete', 'POST', { confirm: 'DELETE' }, bearer(owner.token)));
    expect(res.status).toBe(200);
    expect(await User.exists({ _id: owner.userId })).toBeNull();
    const p = await Partner.findById(owner.partnerId).lean<Record<string, any>>();
    expect(p).toMatchObject({ isActive: false, userId: `deleted:${owner.partnerId}` });
    expect(p!.deletedAt).toBeInstanceOf(Date);
    expect((await getShopByCode(req(`/api/shops/${owner.code}`, 'GET'), { params: Promise.resolve({ code: owner.code }) })).status).toBe(404);
  });

  it('owner with shop orders in progress cannot delete the account', async () => {
    const owner = await shopOwner();
    await insertOrder({ partnerId: owner.partnerId, status: 'paid', customerInfo: { name: 'X', phone: '1', email: 'x@example.com' } });
    const res = await deleteAccountRoute(req('/api/account/delete', 'POST', { confirm: 'DELETE' }, bearer(owner.token)));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'orders_in_progress' });
    expect(await User.exists({ _id: owner.userId })).toBeTruthy();
  });
});
