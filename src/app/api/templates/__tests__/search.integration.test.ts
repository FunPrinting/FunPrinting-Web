import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ session: null as null | { user: { id?: string; email: string; name?: string } } }));
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => mocks.session) }));
import User from '@/models/User';
import DynamicTemplate from '@/models/DynamicTemplate';
import Payment from '@/models/Payment';
import TemplateUse from '@/models/TemplateUse';
import { invalidateCatalog } from '@/lib/templates/catalog';
import { GET as searchRoute } from '@/app/api/templates/search/route';
import { GET as suggestRoute } from '@/app/api/templates/suggest/route';
import { GET as listRoute } from '@/app/api/templates/route';
let mongo: MongoMemoryServer;
const get = async (route: (r: NextRequest) => Promise<Response>, url: string) => {
  const res = await route(new NextRequest(`http://localhost${url}`));
  return { status: res.status, body: await res.json() };
};
const tpl = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, name, description: `${name} description`, pdfUrl: 'x', placeholders: ['Student Name'], createdBy: 'owner@test.dev', createdByEmail: 'owner@test.dev', createdByName: 'Owner', isPublic: true, createdByType: 'user', ...over,
});
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('search');
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});
beforeEach(async () => {
  invalidateCatalog();
  mocks.session = null;
  await Promise.all([User.deleteMany({}), DynamicTemplate.deleteMany({}), Payment.collection.deleteMany({}), TemplateUse.deleteMany({})]);
  const [, me] = await User.create([{ name: 'Owner', email: 'owner@test.dev' }, { name: 'Me', email: 'me@test.dev', favoriteTemplateIds: ['os'] }]);
  await DynamicTemplate.create([
    tpl('cd', 'Compiler Design Lab File'),
    tpl('cd2', 'Compiler notes', { ratingAvg: 4.8, ratingCount: 30 }),
    tpl('os', 'Operating Systems Lab', { placeholders: ['Roll Number'] }),
    tpl('secret', 'Compiler secret draft', { isPublic: false }),
    tpl('mine', 'My compiler cover', { isPublic: false, createdBy: 'me@test.dev', createdByEmail: 'me@test.dev', createdByUserId: me._id, createdByName: 'Me' }),
  ]);
  await Payment.collection.insertMany([1, 2, 3].map((i) => ({ referenceId: `r${i}`, purpose: 'template', templateId: 'cd', status: 'paid', userEmail: `b${i}@test.dev` })));
});
describe('GET /api/templates/search', () => {
  it('ranks by relevance, hides other people’s private templates, and answers with card fields', async () => {
    const { body } = await get(searchRoute, '/api/templates/search?q=complier');
    expect(body.success).toBe(true);
    const ids = body.templates.map((t: { id: string }) => t.id);
    expect(ids).toEqual(expect.arrayContaining(['cd', 'cd2']));
    expect(ids).not.toContain('secret');
    expect(ids).not.toContain('mine');
    const cd = body.templates.find((t: { id: string }) => t.id === 'cd');
    expect(cd).toMatchObject({ name: 'Compiler Design Lab File', purchaseCount: 3, rank: 1, isMine: false, isFavorite: false, ratingCount: 0 });
    expect(cd.createdByEmail).toBeUndefined();
    expect(cd.pdfUrl).toBeUndefined();
  });
  it('includes the caller’s own private templates and filters by tab', async () => {
    mocks.session = { user: { email: 'me@test.dev' } };
    const all = await get(searchRoute, '/api/templates/search?q=compiler');
    expect(all.body.templates.map((t: { id: string }) => t.id)).toContain('mine');
    const mine = await get(searchRoute, '/api/templates/search?q=compiler&view=mine');
    expect(mine.body.templates.map((t: { id: string }) => t.id)).toEqual(['mine']);
    const fav = await get(searchRoute, '/api/templates/search?q=lab&view=favourites');
    expect(fav.body.templates.map((t: { id: string }) => t.id)).toEqual(['os']);
    expect(fav.body.templates[0].isFavorite).toBe(true);
  });
  it('matches field names and pages with a cursor', async () => {
    expect((await get(searchRoute, '/api/templates/search?q=roll')).body.templates.map((t: { id: string }) => t.id)).toEqual(['os']);
    const p1 = await get(searchRoute, '/api/templates/search?q=compiler&limit=1');
    expect(p1.body.templates).toHaveLength(1);
    expect(p1.body.total).toBe(2);
    const p2 = await get(searchRoute, `/api/templates/search?q=compiler&limit=1&cursor=${p1.body.nextCursor}`);
    expect(p2.body.templates).toHaveLength(1);
    expect(p2.body.nextCursor).toBeNull();
    expect(p2.body.templates[0].id).not.toBe(p1.body.templates[0].id);
  });
  it('suggests close names when nothing matches, and rejects an empty query', async () => {
    const { body } = await get(searchRoute, '/api/templates/search?q=kompilar%20dezine');
    expect(body.templates).toEqual([]);
    expect(body.didYouMean[0]).toMatchObject({ name: expect.stringMatching(/Compiler/) });
    expect((await get(searchRoute, '/api/templates/search?q=')).status).toBe(400);
  });
  it('free uses count towards popularity', async () => {
    await TemplateUse.create({ templateId: 'os', userId: 'u1', count: 40 });
    invalidateCatalog();
    const { body } = await get(searchRoute, '/api/templates/search?q=lab');
    expect(body.templates[0].id).toBe('os');
  });
});
describe('GET /api/templates/suggest', () => {
  it('returns up to 8 names with the matched part marked', async () => {
    const { body } = await get(suggestRoute, '/api/templates/suggest?q=comp');
    expect(body.suggestions.length).toBeGreaterThan(0);
    expect(body.suggestions.length).toBeLessThanOrEqual(8);
    const s = body.suggestions.find((x: { id: string }) => x.id === 'cd');
    expect(s.highlight).toEqual([[0, 4]]);
    expect(body.suggestions.map((x: { id: string }) => x.id)).not.toContain('secret');
    expect((await get(suggestRoute, '/api/templates/suggest?q=')).body.suggestions).toEqual([]);
  });
});
describe('GET /api/templates', () => {
  it('still lists public plus own templates without categories being required', async () => {
    mocks.session = { user: { email: 'me@test.dev' } };
    const { body } = await get(listRoute, '/api/templates');
    expect(body.templates.map((t: { id: string }) => t.id).sort()).toEqual(['cd', 'cd2', 'mine', 'os']);
    expect(body.templates.find((t: { id: string }) => t.id === 'mine').isMine).toBe(true);
  });
});
