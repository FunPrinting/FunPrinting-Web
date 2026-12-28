import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ user: null as null | { id: string; email: string; name: string; role: string } }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => (session.user ? { user: session.user } : null)) }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/wssClient', () => ({ notifyPartnerChat: vi.fn(async () => ({ ok: true })), notifyPartnerJobs: vi.fn(async () => ({ ok: true })) }));

import { GET as listOrOpenGET, POST as openConversation } from '@/app/api/chat/conversations/route';
import { GET as getMessages, POST as postMessage } from '@/app/api/chat/conversations/[id]/messages/route';
import { loadAiGroundContext } from '@/lib/chat/aiResponder';
import { claimAiCall, claimBotReplySlot, resetMemoryLimits } from '@/lib/chat/limits';
import Conversation from '@/models/Conversation';
import ChatMessage from '@/models/ChatMessage';
import Partner from '@/models/Partner';
import Order from '@/models/Order';
import PickupBroadcast from '@/models/PickupBroadcast';

const ALICE = { id: '64b7f0c2a1e4d5f6a7b8c9d1', email: 'alice@example.com', name: 'Alice', role: 'customer' };
const MALLORY = { id: '64b7f0c2a1e4d5f6a7b8c9d2', email: 'mallory@example.com', name: 'Mallory', role: 'customer' };

let mongo: MongoMemoryServer;
let partnerId = '';

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (url: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

async function openChat(as = ALICE): Promise<string> {
  session.user = as;
  const res = await openConversation(req('/api/chat/conversations', { partnerId }));
  const data = await res.json();
  expect(res.status).toBe(200);
  return data.conversation.conversationId;
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('chat');
  process.env.NEXTAUTH_SECRET = 'x'.repeat(32);
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
  await Promise.all([Conversation.init(), ChatMessage.init()]);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  resetMemoryLimits();
  vi.stubEnv('GEMINI_API_KEY', '');
  session.user = null;
  const partner = await Partner.create({
    userId: 'owner-1',
    businessName: 'Campus Prints',
    isActive: true,
    location: { type: 'Point', coordinates: [77, 28] },
    deliveryPoints: [{ name: 'Let Me Bake', location: { type: 'Point', coordinates: [77, 28] }, isActive: true }],
  });
  partnerId = String(partner._id);
});

describe('M2: message paging', () => {
  it('first load returns the newest page in ascending order, then older pages', async () => {
    const id = await openChat();
    const base = Date.UTC(2026, 0, 1);
    await ChatMessage.insertMany(
      Array.from({ length: 60 }, (_, i) => ({
        conversationId: id,
        senderType: 'customer',
        senderId: ALICE.id,
        senderName: 'Alice',
        body: `m${i}`,
        createdAt: new Date(base + i * 1000),
      }))
    );
    const first = await (await getMessages(req(`/api/chat/conversations/${id}/messages`), params(id))).json();
    expect(first.messages).toHaveLength(50);
    expect(first.messages[0].body).toBe('m10');
    expect(first.messages[49].body).toBe('m59');
    expect(first.hasOlder).toBe(true);
    const oldest = first.messages[0];
    const older = await (
      await getMessages(req(`/api/chat/conversations/${id}/messages?before=${new Date(oldest.createdAt).toISOString()}&beforeId=${oldest._id}`), params(id))
    ).json();
    expect(older.messages.map((m: { body: string }) => m.body)).toEqual(Array.from({ length: 10 }, (_, i) => `m${i}`));
    expect(older.hasOlder).toBe(false);
    const last = first.messages[49];
    const newer = await (
      await getMessages(req(`/api/chat/conversations/${id}/messages?after=${new Date(last.createdAt).toISOString()}&afterId=${last._id}`), params(id))
    ).json();
    expect(newer.messages).toHaveLength(0);
  });
});

describe('access', () => {
  it('a stranger cannot read or post in another customer’s chat', async () => {
    const id = await openChat(ALICE);
    session.user = MALLORY;
    expect((await getMessages(req(`/api/chat/conversations/${id}/messages`), params(id))).status).toBe(403);
    expect((await postMessage(req(`/api/chat/conversations/${id}/messages`, { body: 'hi' }), params(id))).status).toBe(403);
    session.user = null;
    expect((await getMessages(req(`/api/chat/conversations/${id}/messages`), params(id))).status).toBe(401);
    session.user = MALLORY;
    const list = await (await listOrOpenGET(req('/api/chat/conversations?role=customer'))).json();
    expect(list.conversations).toHaveLength(0);
  });

  it('refuses to open a chat with an inactive or unknown shop', async () => {
    await Partner.updateOne({ _id: partnerId }, { $set: { isActive: false } });
    session.user = ALICE;
    const res = await openConversation(req('/api/chat/conversations', { partnerId }));
    expect(res.status).toBe(404);
    const unknown = await openConversation(req('/api/chat/conversations', { partnerId: '64b7f0c2a1e4d5f6a7b8c9ff' }));
    expect(unknown.status).toBe(404);
    expect(await Conversation.countDocuments()).toBe(0);
  });
});

describe('H2: rate limits and Gemini spend', () => {
  it('parallel posts cannot exceed the per-conversation limit and get one bot reply', async () => {
    const id = await openChat();
    session.user = ALICE;
    const results = await Promise.all(
      Array.from({ length: 26 }, (_, i) => postMessage(req(`/api/chat/conversations/${id}/messages`, { body: `what is my order status ${i}` }), params(id)))
    );
    const ok = results.filter((r) => r.status === 200).length;
    const limited = results.filter((r) => r.status === 429).length;
    expect(ok).toBe(20);
    expect(limited).toBe(6);
    expect(await ChatMessage.countDocuments({ conversationId: id, senderType: 'customer' })).toBe(20);
    // The atomic throttle lets exactly one of the racing requests reply
    expect(await ChatMessage.countDocuments({ conversationId: id, senderType: 'ai_bot' })).toBe(1);
  });

  it('per-user limit applies across conversations', async () => {
    const second = await Partner.create({ userId: 'owner-2', businessName: 'Other', isActive: true, location: { type: 'Point', coordinates: [77, 28] } });
    const a = await openChat();
    session.user = ALICE;
    const b = (await (await openConversation(req('/api/chat/conversations', { partnerId: String(second._id) }))).json()).conversation.conversationId;
    const statuses: number[] = [];
    for (let i = 0; i < 32; i++) {
      const id = i % 2 ? a : b;
      statuses.push((await postMessage(req(`/api/chat/conversations/${id}/messages`, { body: `hello ${i}` }), params(id))).status);
    }
    expect(statuses.filter((s) => s === 200)).toHaveLength(30);
    expect(statuses.slice(30)).toEqual([429, 429]);
  });

  it('caps Gemini calls per conversation per day atomically', async () => {
    const id = await openChat();
    const now = new Date('2026-03-01T06:00:00Z');
    const claims = await Promise.all(Array.from({ length: 30 }, () => claimAiCall(id, now, 25)));
    expect(claims.filter(Boolean)).toHaveLength(25);
    expect(await claimAiCall(id, now, 25)).toBe(false);
    // Next IST day: a fresh budget
    expect(await claimAiCall(id, new Date('2026-03-02T06:00:00Z'), 25)).toBe(true);
    expect((await Conversation.findOne({ conversationId: id }).lean())?.aiUsage).toEqual({ day: '2026-03-02', count: 1 });
  });

  it('stops calling Gemini once the daily cap is reached, falling back to grounded replies', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-key');
    const fetchMock = vi.fn(async () => Response.json({ candidates: [{ content: { parts: [{ text: 'From Gemini' }] } }] }));
    vi.stubGlobal('fetch', fetchMock);
    const id = await openChat();
    await Conversation.updateOne({ conversationId: id }, { $set: { aiUsage: { day: new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10), count: 25 } } });
    session.user = ALICE;
    const res = await (await postMessage(req(`/api/chat/conversations/${id}/messages`, { body: 'what are your timings?' }), params(id))).json();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.aiMessage.metadata).toMatchObject({ source: 'grounded_fallback', fallbackReason: 'ai_budget_exhausted' });
  });

  it('bot reply slot is claimed by one of many racing callers', async () => {
    const id = await openChat();
    const now = new Date();
    const wins = await Promise.all(Array.from({ length: 10 }, () => claimBotReplySlot(id, now)));
    expect(wins.filter(Boolean)).toHaveLength(1);
    expect(await claimBotReplySlot(id, new Date(now.getTime() + 3500))).toBe(true);
  });
});

describe('M1: pickup broadcasts', () => {
  beforeEach(async () => {
    await PickupBroadcast.create({ partnerId, partnerName: 'Campus Prints', pickupPointName: 'Let Me Bake', message: 'At the gate, blue jacket', recipientCount: 1, emailsSent: 0, sentByUserId: 'owner-1' });
  });

  it('a stranger cannot read a pickup point’s broadcast by naming it', async () => {
    const id = await openChat(MALLORY);
    // Even if a pickup point name got onto the conversation (old clients sent one)
    await Conversation.updateOne({ conversationId: id }, { $set: { pickupPointName: 'Let Me Bake' } });
    const conv = await Conversation.findOne({ conversationId: id }).lean();
    const ctx = await loadAiGroundContext(conv!);
    expect(ctx?.latestBroadcast).toBeNull();
  });

  it('a customer with an active order at that pickup point sees it', async () => {
    const id = await openChat(ALICE);
    await Order.collection.insertOne({
      orderId: 'ORD1',
      customerInfo: { name: 'Alice', phone: '9876543210', email: ALICE.email },
      partnerId,
      status: 'printed',
      deliveryOption: { type: 'pickup', partnerDeliveryPoint: 'Let Me Bake' },
      amount: 10,
    });
    const conv = await Conversation.findOne({ conversationId: id }).lean();
    const ctx = await loadAiGroundContext(conv!);
    expect(ctx?.latestBroadcast?.message).toBe('At the gate, blue jacket');
    // Once collected, the broadcast is no longer shared
    await Order.collection.updateOne({ orderId: 'ORD1' }, { $set: { status: 'completed' } });
    expect((await loadAiGroundContext(conv!))?.latestBroadcast).toBeNull();
  });
});
