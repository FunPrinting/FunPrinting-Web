import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest, NextResponse } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  session: null as null | { user: { email: string; name?: string } },
  limited: false,
  emails: [] as Array<{ kind: string; to: string }>,
}));
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => mocks.session) }));
vi.mock('@/lib/ratelimit', () => ({
  checkRateLimit: vi.fn(async () => (mocks.limited ? NextResponse.json({ success: false, error: 'Too many requests' }, { status: 429 }) : null)),
  getClientIdentifier: () => '203.0.113.9',
  reviewWriteRateLimit: {},
  generationRateLimit: {},
}));
vi.mock('@/lib/templates/reviewEmails', () => ({
  sendNewReviewEmail: vi.fn(async (o: { to: string }) => mocks.emails.push({ kind: 'review', to: o.to })),
  sendReviewReplyEmail: vi.fn(async (o: { to: string }) => mocks.emails.push({ kind: 'reply', to: o.to })),
}));
import User from '@/models/User';
import DynamicTemplate from '@/models/DynamicTemplate';
import Payment from '@/models/Payment';
import TemplateUse from '@/models/TemplateUse';
import TemplateReview from '@/models/TemplateReview';
import { recordTemplateUse } from '@/lib/templates/uses';
import * as reviews from '@/app/api/templates/[id]/reviews/route';
import * as reply from '@/app/api/templates/[id]/reviews/[reviewId]/reply/route';
import { POST as report } from '@/app/api/templates/[id]/reviews/[reviewId]/report/route';
import { PATCH as adminPatch, } from '@/app/api/admin/template-reviews/[reviewId]/route';
import { GET as adminList } from '@/app/api/admin/template-reviews/route';

let mongo: MongoMemoryServer;
const ids: Record<string, string> = {};
const as = (who: string | null) => (mocks.session = who ? { user: { email: `${who}@test.dev`, name: who === 'riya' ? 'Riya Sharma' : who } } : null);
const req = (url: string, method = 'GET', body?: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const call = async (fn: (r: NextRequest, c: never) => Promise<Response>, url: string, params: Record<string, string>, method = 'GET', body?: unknown) => {
  const res = await fn(req(url, method, body), { params: Promise.resolve(params) } as never);
  return { status: res.status, body: await res.json() };
};
const list = (tid = 'free', q = '') => call(reviews.GET, `/api/templates/${tid}/reviews${q}`, { id: tid });
const write = (method: 'POST' | 'PUT' | 'DELETE', body?: unknown, tid = 'free') => call(reviews[method], `/api/templates/${tid}/reviews`, { id: tid }, method, body);
const agg = async (tid = 'free') => DynamicTemplate.findOne({ id: tid }).select('ratingAvg ratingCount ratingSum').lean<{ ratingAvg: number; ratingCount: number; ratingSum: number }>();
const recordUse = (who: string, tid = 'free') => recordTemplateUse(tid, { id: ids[who], email: `${who}@test.dev` });

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('reviews');
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
  await TemplateReview.init();
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});
beforeEach(async () => {
  vi.stubEnv('ADMIN_EMAILS', 'admin@test.dev');
  mocks.session = null;
  mocks.limited = false;
  mocks.emails.length = 0;
  await Promise.all([User.deleteMany({}), DynamicTemplate.deleteMany({}), Payment.collection.deleteMany({}), TemplateUse.deleteMany({}), TemplateReview.deleteMany({})]);
  const users = await User.create(['owner', 'riya', 'b', 'c', 'd', 'admin', 'nobody', 'buyer'].map((n) => ({ name: n === 'riya' ? 'Riya Sharma' : n, email: `${n}@test.dev` })));
  for (const u of users) ids[u.email.split('@')[0]] = String(u._id);
  const base = { description: 'd', pdfUrl: 'x', placeholders: ['Name'], createdBy: 'owner@test.dev', createdByEmail: 'owner@test.dev', createdByUserId: ids.owner, createdByName: 'Owner', createdByType: 'user' };
  await DynamicTemplate.create([
    { ...base, id: 'free', name: 'Free lab file', isPublic: true },
    { ...base, id: 'paid', name: 'Paid report', isPublic: true, isPaid: true, price: 49 },
    { ...base, id: 'private', name: 'Private', isPublic: false },
  ]);
});

describe('who can review', () => {
  it('needs a signed-in user who used (free) or bought (paid) the template, and not its creator', async () => {
    expect((await write('POST', { rating: 5 })).status).toBe(401);
    as('nobody');
    const nope = await write('POST', { rating: 5 });
    expect(nope.status).toBe(403);
    expect(nope.body.code).toBe('not_used');
    expect((await list()).body.me).toMatchObject({ canReview: false, reason: 'not_used', message: 'Use this template to review it.' });
    as('owner');
    await recordUse('owner');
    expect((await write('POST', { rating: 5 })).body.code).toBe('creator');
    // Free: a recorded use
    as('riya');
    await recordUse('riya');
    expect((await list()).body.me.canReview).toBe(true);
    expect((await write('POST', { rating: 4, text: 'Good' })).status).toBe(201);
    // Paid: a paid purchase (a use of another template doesn't count)
    as('buyer');
    await recordUse('buyer', 'free');
    expect((await write('POST', { rating: 5 }, 'paid')).status).toBe(403);
    await Payment.collection.insertOne({ referenceId: 'r1', purpose: 'template', templateId: 'paid', status: 'paid', userEmail: 'buyer@test.dev' });
    expect((await write('POST', { rating: 5 }, 'paid')).status).toBe(201);
  });
  it('private templates are not found for others', async () => {
    as('riya');
    expect((await list('private')).status).toBe(404);
    expect((await write('POST', { rating: 5 }, 'private')).status).toBe(404);
  });
  it('one review per user, editable and deletable by its author; input is validated and HTML stripped', async () => {
    as('riya');
    await recordUse('riya');
    expect((await write('POST', { rating: 0 })).status).toBe(400);
    expect((await write('POST', { rating: 3, text: 'x'.repeat(1001) })).status).toBe(400);
    const first = await write('POST', { rating: 3, text: '<script>alert(1)</script><b>Nice</b> https://evil.example' });
    expect(first.body.review).toMatchObject({ rating: 3, text: 'alert(1)Nice https://evil.example', userName: 'Riya S.', isMine: true, edited: false });
    expect(first.body.review.userEmail).toBeUndefined();
    expect((await write('POST', { rating: 5 })).status).toBe(409);
    const edited = await write('PUT', { rating: 5, text: 'Even better' });
    expect(edited.body.review).toMatchObject({ rating: 5, text: 'Even better', edited: true });
    expect(await TemplateReview.countDocuments()).toBe(1);
    expect((await write('DELETE')).status).toBe(200);
    expect(await TemplateReview.countDocuments()).toBe(0);
    expect((await write('DELETE')).status).toBe(404);
  });
  it('writes are rate limited', async () => {
    as('riya');
    await recordUse('riya');
    mocks.limited = true;
    expect((await write('POST', { rating: 5 })).status).toBe(429);
  });
  it('emails the creator about a new review', async () => {
    as('riya');
    await recordUse('riya');
    await write('POST', { rating: 5 });
    await vi.waitFor(() => expect(mocks.emails).toEqual([{ kind: 'review', to: 'owner@test.dev' }]));
  });
});

describe('aggregates', () => {
  it('average and count follow create, edit and delete', async () => {
    for (const [who, rating] of [['riya', 5], ['b', 4], ['c', 2]] as const) {
      as(who);
      await recordUse(who);
      await write('POST', { rating });
    }
    expect(await agg()).toMatchObject({ ratingCount: 3, ratingSum: 11, ratingAvg: 3.67 });
    as('c');
    await write('PUT', { rating: 5 });
    expect(await agg()).toMatchObject({ ratingCount: 3, ratingSum: 14, ratingAvg: 4.67 });
    as('b');
    await write('DELETE');
    expect(await agg()).toMatchObject({ ratingCount: 2, ratingSum: 10, ratingAvg: 5 });
    const { body } = await list();
    expect(body.summary.average).toBe(5);
    expect(body.summary.count).toBe(2);
    expect(body.summary.distribution[0]).toEqual({ stars: 5, count: 2, share: 1 });
    as('riya');
    await write('DELETE');
    as('c');
    await write('DELETE');
    expect(await agg()).toMatchObject({ ratingCount: 0, ratingSum: 0, ratingAvg: 0 });
  });
  it('concurrent reviews are all counted', async () => {
    const who = ['riya', 'b', 'c', 'd'];
    for (const w of who) await recordUse(w);
    // Sessions are read per call, so run each review with its own session in sequence of microtasks
    await Promise.all(who.map(async (w) => {
      const review = { templateId: 'free', userId: ids[w], userName: w, rating: 4 };
      await TemplateReview.create(review);
      const { updateAggregate } = await import('@/lib/templates/reviews');
      await updateAggregate('free', null, { rating: 4, counted: true });
    }));
    expect(await agg()).toMatchObject({ ratingCount: 4, ratingSum: 16, ratingAvg: 4 });
  });
});

describe('creator replies', () => {
  async function reviewByRiya() {
    as('riya');
    await recordUse('riya');
    return (await write('POST', { rating: 4, text: 'Good' })).body.review.id as string;
  }
  const r = (method: 'POST' | 'PUT' | 'DELETE', rid: string, body?: unknown) => call(reply[method], `/api/templates/free/reviews/${rid}/reply`, { id: 'free', reviewId: rid }, method, body);
  it('only the creator or an admin can reply, once; they can edit and delete it; the reviewer is emailed', async () => {
    const rid = await reviewByRiya();
    as('b');
    expect((await r('POST', rid, { text: 'Hi' })).status).toBe(403);
    as('riya');
    expect((await r('POST', rid, { text: 'Hi' })).status).toBe(403);
    as('owner');
    expect((await r('POST', rid, { text: '' })).status).toBe(400);
    const made = await r('POST', rid, { text: 'Thanks <i>Riya</i>!' });
    expect(made.status).toBe(201);
    expect(made.body.review.reply).toMatchObject({ text: 'Thanks Riya!', edited: false });
    expect((await r('POST', rid, { text: 'Again' })).status).toBe(409);
    await vi.waitFor(() => expect(mocks.emails).toContainEqual({ kind: 'reply', to: 'riya@test.dev' }));
    expect((await r('PUT', rid, { text: 'Thank you' })).body.review.reply).toMatchObject({ text: 'Thank you', edited: true });
    expect((await list()).body.me).toMatchObject({ isCreator: true, canReply: true, canReview: false, reason: 'creator' });
    expect((await r('DELETE', rid)).body.review.reply).toBeNull();
    as('admin');
    expect((await r('POST', rid, { text: 'From the team' })).status).toBe(201);
    // A reply doesn't mark the review itself as edited
    expect((await list()).body.reviews[0]).toMatchObject({ edited: false, reply: { text: 'From the team' } });
  });
});

describe('reports', () => {
  it('3 reports hide a review and take it out of the rating; an admin can unhide it', async () => {
    as('riya');
    await recordUse('riya');
    const rid = (await write('POST', { rating: 1, text: 'Bad' })).body.review.id as string;
    const rep = (who: string | null) => (as(who), call(report, `/api/templates/free/reviews/${rid}/report`, { id: 'free', reviewId: rid }, 'POST', { reason: 'spam' }));
    expect((await rep(null)).status).toBe(401);
    expect((await rep('riya')).status).toBe(400); // own review
    expect((await rep('b')).body.hidden).toBe(false);
    expect((await rep('b')).body.hidden).toBe(false); // same user twice counts once
    expect((await rep('c')).body.hidden).toBe(false);
    expect((await rep('d')).body.hidden).toBe(true);
    expect((await rep('nobody')).body.hidden).toBe(true);
    expect(await agg()).toMatchObject({ ratingCount: 0, ratingAvg: 0 });
    as('b');
    expect((await list()).body.reviews).toEqual([]);
    // The author still sees it
    as('riya');
    expect((await list()).body.reviews[0]).toMatchObject({ id: rid, hidden: true });
    // Admin list and unhide
    as('b');
    expect((await call(adminPatch, `/api/admin/template-reviews/${rid}`, { reviewId: rid }, 'PATCH', { hidden: false })).status).toBe(403);
    as('admin');
    const hidden = await call(adminList as never, '/api/admin/template-reviews', {});
    expect(hidden.body.reviews.map((x: { id: string }) => x.id)).toEqual([rid]);
    expect((await call(adminPatch, `/api/admin/template-reviews/${rid}`, { reviewId: rid }, 'PATCH', { hidden: false })).body.hidden).toBe(false);
    expect(await agg()).toMatchObject({ ratingCount: 1, ratingAvg: 1 });
    // Unhiding twice doesn't count it twice
    await call(adminPatch, `/api/admin/template-reviews/${rid}`, { reviewId: rid }, 'PATCH', { hidden: false });
    expect(await agg()).toMatchObject({ ratingCount: 1 });
    as('b');
    expect((await list()).body.reviews).toHaveLength(1);
  });
});

describe('list', () => {
  it('sorts by recent, rating and helpful, and pages with a cursor', async () => {
    const docs = Array.from({ length: 12 }, (_, i) => ({ templateId: 'free', userId: `u${i}`, userName: `U${i}`, rating: (i % 5) + 1, text: 'x'.repeat(i), createdAt: new Date(2026, 0, i + 1) }));
    await TemplateReview.insertMany(docs);
    await TemplateReview.updateOne({ userId: 'u0' }, { reply: { text: 'Thanks', at: new Date(), byUserId: ids.owner } });
    const recent = await list('free', '?sort=recent');
    expect(recent.body.reviews).toHaveLength(10);
    expect(recent.body.reviews[0].userName).toBe('U11');
    const next = await list('free', `?sort=recent&cursor=${recent.body.nextCursor}`);
    expect(next.body.reviews.map((x: { userName: string }) => x.userName)).toEqual(['U1', 'U0']);
    expect(next.body.nextCursor).toBeNull();
    expect((await list('free', '?sort=rating')).body.reviews[0].rating).toBe(5);
    expect((await list('free', '?sort=helpful')).body.reviews[0].userName).toBe('U0');
  });
});
