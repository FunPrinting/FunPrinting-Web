import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const sched = vi.hoisted(() => ({ calls: [] as Array<{ path: string; delay: number; id: string }> }));
vi.mock('@/lib/jobs/scheduler', () => ({
  scheduleCall: vi.fn(async (path: string, _body: unknown, delay: number, id: string) => { sched.calls.push({ path, delay, id }); return true; }),
}));

import { checkPushReceipts, EXPO_PUSH_URL, EXPO_RECEIPTS_URL, sendExpoPush, type PushMessage } from '@/lib/push/expo';
import CustomerDevice from '@/models/CustomerDevice';
import PartnerDevice from '@/models/PartnerDevice';
import PushTicket from '@/models/PushTicket';

let mongo: MongoMemoryServer;
const tok = (i: number) => `ExponentPushToken[tok${String(i).padStart(6, '0')}]`;
const msg = (to: string): PushMessage => ({ to, title: 'T', body: 'B', data: { url: 'funprinting://orders/ORD1', kind: 'order_paid', orderId: 'ORD1' }, channelId: 'orders' });

type Handler = (url: string, body: any, init: RequestInit) => { status?: number; json: unknown };
let handler: Handler;
const calls: Array<{ url: string; body: any; headers: Record<string, string> }> = [];

function okTickets(body: any[]) {
  return { json: { data: body.map((_m, i) => ({ status: 'ok', id: `tkt_${calls.length}_${i}` })) } };
}

async function customerDevice(i: number, token = tok(i)) {
  return CustomerDevice.create({
    deviceId: `cdev_${i}`,
    userId: '64b7f0c2a1e4d5f6a7b8c9d1',
    name: 'Phone',
    refreshTokenHash: `h${i}`,
    refreshExpiresAt: new Date(Date.now() + 86400_000),
    lastSeenAt: new Date(),
    expoPushToken: token,
  });
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('expo');
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
  await PushTicket.init();
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  calls.length = 0;
  sched.calls.length = 0;
  handler = (_url, body) => okTickets(body);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, body, headers: init.headers as Record<string, string> });
    const r = handler(url, body, init);
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }));
});

describe('sendExpoPush', () => {
  it('sends in batches of at most 100 and stores the tickets', async () => {
    const result = await sendExpoPush('customer', Array.from({ length: 250 }, (_v, i) => msg(tok(i))));
    expect(calls.map((c) => c.body.length)).toEqual([100, 100, 50]);
    expect(calls.every((c) => c.url === EXPO_PUSH_URL)).toBe(true);
    expect(calls[0].body[0]).toEqual({ to: tok(0), title: 'T', body: 'B', data: { url: 'funprinting://orders/ORD1', kind: 'order_paid', orderId: 'ORD1' }, sound: 'default', channelId: 'orders', priority: 'default' });
    expect(result).toEqual({ sent: 250, failed: 0, invalidTokens: [] });
    expect(await PushTicket.countDocuments({ audience: 'customer' })).toBe(250);
    // one delayed receipt check for this 15-minute window, ≥15 minutes away
    expect(sched.calls).toHaveLength(1);
    expect(sched.calls[0].path).toBe('/api/jobs/push-receipts');
    expect(sched.calls[0].delay).toBeGreaterThanOrEqual(15 * 60);
  });

  it('sends Authorization only when EXPO_ACCESS_TOKEN is set', async () => {
    await sendExpoPush('customer', [msg(tok(1))]);
    expect(calls[0].headers.Authorization).toBeUndefined();
    vi.stubEnv('EXPO_ACCESS_TOKEN', 'expo-secret');
    await sendExpoPush('customer', [msg(tok(1))]);
    expect(calls[1].headers.Authorization).toBe('Bearer expo-secret');
  });

  it('clears a token when its ticket says DeviceNotRegistered', async () => {
    await customerDevice(1);
    await customerDevice(2);
    handler = (_url, body) => ({
      json: {
        data: body.map((m: any) =>
          m.to === tok(1)
            ? { status: 'error', message: `"${tok(1)}" is not a registered push notification recipient`, details: { error: 'DeviceNotRegistered', expoPushToken: tok(1) } }
            : { status: 'ok', id: 'tkt_ok' }
        ),
      },
    });
    const result = await sendExpoPush('customer', [msg(tok(1)), msg(tok(2))]);
    expect(result).toEqual({ sent: 1, failed: 1, invalidTokens: [tok(1)] });
    expect((await CustomerDevice.findOne({ deviceId: 'cdev_1' }).lean())?.expoPushToken).toBeUndefined();
    expect((await CustomerDevice.findOne({ deviceId: 'cdev_2' }).lean())?.expoPushToken).toBe(tok(2));
  });

  it('retries once on a 5xx and gives up without throwing', async () => {
    let n = 0;
    handler = (_url, body) => (++n === 1 ? { status: 503, json: { errors: [{ code: 'INTERNAL' }] } } : okTickets(body));
    expect((await sendExpoPush('customer', [msg(tok(1))])).sent).toBe(1);
    expect(calls).toHaveLength(2);
    handler = () => ({ status: 500, json: {} });
    expect(await sendExpoPush('customer', [msg(tok(1))])).toEqual({ sent: 0, failed: 1, invalidTokens: [] });
    handler = () => ({ status: 400, json: { errors: [{ code: 'VALIDATION_ERROR' }] } });
    calls.length = 0;
    expect((await sendExpoPush('customer', [msg(tok(1))])).failed).toBe(1);
    expect(calls).toHaveLength(1); // 4xx is not retried
  });
});

describe('checkPushReceipts', () => {
  it('clears tokens with DeviceNotRegistered receipts and deletes checked tickets', async () => {
    await PartnerDevice.create({ deviceId: 'dev_1', partnerId: 'p1', userId: 'u1', name: 'Phone', refreshTokenHash: 'h', refreshExpiresAt: new Date(Date.now() + 86400_000), lastSeenAt: new Date(), expoPushToken: tok(1) });
    await customerDevice(2);
    const old = new Date(Date.now() - 20 * 60_000);
    await PushTicket.create([
      { ticketId: 'a', token: tok(1), audience: 'partner', createdAt: old },
      { ticketId: 'b', token: tok(2), audience: 'customer', createdAt: old },
      { ticketId: 'c', token: tok(2), audience: 'customer', createdAt: old }, // no receipt yet
      { ticketId: 'd', token: tok(2), audience: 'customer', createdAt: new Date() }, // too new to ask
    ]);
    handler = () => ({ json: { data: { a: { status: 'error', details: { error: 'DeviceNotRegistered' } }, b: { status: 'ok' } } } });
    const report = await checkPushReceipts();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(EXPO_RECEIPTS_URL);
    expect(calls[0].body.ids.sort()).toEqual(['a', 'b', 'c']);
    expect(report).toEqual({ checked: 2, invalid: 1, pending: 1 });
    expect((await PartnerDevice.findOne({ deviceId: 'dev_1' }).lean())?.expoPushToken).toBeUndefined();
    expect((await CustomerDevice.findOne({ deviceId: 'cdev_2' }).lean())?.expoPushToken).toBe(tok(2));
    expect((await PushTicket.find().lean()).map((t) => t.ticketId).sort()).toEqual(['c', 'd']);
  });

  it('keeps tickets when Expo is unreachable', async () => {
    await PushTicket.create({ ticketId: 'a', token: tok(1), audience: 'customer', createdAt: new Date(Date.now() - 20 * 60_000) });
    handler = () => ({ status: 502, json: {} });
    expect(await checkPushReceipts()).toEqual({ checked: 0, invalid: 0, pending: 1 });
    expect(await PushTicket.countDocuments()).toBe(1);
  });
});
