import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { corpusCases } from '../../../../../scripts/test-corpus/cases';
import { checkFilled } from '../../../../../scripts/test-corpus/checks';

/**
 * A realistic corpus .docx through the API: create (uploaded Word file) → GET → generate-fill-pdf,
 * then the filled DOCX that was stored. Real MongoDB (in memory); storage, converter, Redis faked.
 */
const mocks = vi.hoisted(() => {
  process.env.UPSTASH_REDIS_REST_URL ||= 'https://fake-upstash.test';
  process.env.UPSTASH_REDIS_REST_TOKEN ||= 'token';
  return {
    session: null as null | { user: { id?: string; email: string; name?: string } },
    files: new Map<string, Buffer>(),
    redis: new Map<string, unknown>(),
    after: [] as Array<() => unknown>,
    converted: [] as Buffer[],
  };
});
vi.mock('@upstash/redis', () => ({
  Redis: class {
    async get(k: string) {
      return mocks.redis.get(k) ?? null;
    }
    async set(k: string, v: unknown) {
      mocks.redis.set(k, structuredClone(v));
      return 'OK';
    }
    async del(k: string) {
      mocks.redis.delete(k);
      return 1;
    }
  },
}));
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => mocks.session) }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (fn: () => unknown) => void mocks.after.push(fn) }));
vi.mock('@/lib/ratelimit', () => ({ checkRateLimit: vi.fn(async () => null), getClientIdentifier: () => '203.0.113.9', generationRateLimit: {} }));
vi.mock('@/lib/storage', () => ({
  resolveStorageProviderName: () => 'cloudinary',
  deleteFile: vi.fn(async () => undefined),
  uploadFile: vi.fn(async (buf: Buffer, folder: string) => {
    const url = `https://files.test/${folder}/${mocks.files.size}.docx`;
    mocks.files.set(url, Buffer.from(buf));
    return url;
  }),
}));
vi.mock('@/lib/documents/fileUrls', async (orig) => {
  const actual = await orig<typeof import('@/lib/documents/fileUrls')>();
  return {
    ...actual,
    isTrustedFileUrl: (u: unknown) => typeof u === 'string' && u.startsWith('https://files.test/'),
    fetchTrustedFile: vi.fn(async (u: string) => {
      const b = mocks.files.get(u);
      if (!b) throw new actual.FileFetchError('That file is not from our storage', 400);
      return { buffer: b, contentType: null };
    }),
  };
});
vi.mock('@/lib/documents/convert', () => ({
  ConversionError: class extends Error {
    attempts = [];
  },
  docxToPdf: vi.fn(async (docx: Buffer) => {
    mocks.converted.push(docx);
    return { pdf: Buffer.from(`%PDF-1.4 ${'x'.repeat(200)}`), provider: 'libreoffice' };
  }),
}));

import User from '@/models/User';
import { POST as createRoute } from '@/app/api/templates/create/route';
import { GET as getRoute } from '@/app/api/templates/[id]/route';
import { POST as generate } from '@/app/api/templates/generate-fill-pdf/route';

let mongo: MongoMemoryServer;
const json = (url: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('tplcorpus');
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});
beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  mocks.files.clear();
  mocks.redis.clear();
  mocks.after.length = 0;
  mocks.converted.length = 0;
  const u = await User.create({ name: 'Owner', email: 'owner@test.dev' });
  mocks.session = { user: { id: u._id.toString(), email: u.email, name: u.name } };
});

describe('template API with corpus documents', () => {
  for (const id of ['c05-headers-notes', 'c09-unicode-values', 'c06-textbox']) {
    it(`${id}: create from the uploaded file, read the form, fill, store the filled .docx`, async () => {
      const c = corpusCases.find((x) => x.id === id)!;
      const source = await c.build();
      mocks.files.set('https://files.test/raw-templates/upload.docx', source);
      // No placeholders from the page: the server reads them from the file
      const created = await createRoute(
        json('/api/templates/create', 'POST', { templateName: c.title.slice(0, 90), wordContent: { paragraphs: [], tables: [] }, pdfUrl: 'https://files.test/raw-templates/upload.docx', isPublic: true })
      );
      const { templateId, success } = await created.json();
      expect(success).toBe(true);

      const got = await (await getRoute(json(`/api/templates/${templateId}`, 'GET'), { params: Promise.resolve({ id: templateId }) })).json();
      const keys: string[] = got.template.formSchema.map((f: { key: string }) => f.key);
      expect([...keys].sort()).toEqual([...c.placeholders!].sort());

      // The customer answers exactly the form's fields
      const formData = Object.fromEntries(keys.map((k) => [k, c.data[k]]));
      const res = await generate(json('/api/templates/generate-fill-pdf', 'POST', { templateId, formData }));
      const body = await res.json();
      expect(res.status, JSON.stringify(body)).toBe(200);
      const stored = mocks.files.get(body.wordUrl)!;
      expect(await checkFilled(c, source, stored)).toEqual([]);
      for (const fn of mocks.after) await fn();
      // The filled document is converted (create also converts the blank template for its card preview)
      expect(mocks.converted.some((b) => b.equals(stored))).toBe(true);
    }, 60_000);
  }

  it('refuses a password-protected upload with a reason', async () => {
    mocks.files.set('https://files.test/raw-templates/locked.docx', await corpusCases.find((x) => x.id === 'c10f-encrypted')!.build());
    const res = await createRoute(json('/api/templates/create', 'POST', { templateName: 'Locked', wordContent: { paragraphs: [], tables: [] }, pdfUrl: 'https://files.test/raw-templates/locked.docx' }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/password-protected/);
  });
});

