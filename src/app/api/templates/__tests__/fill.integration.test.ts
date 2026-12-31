import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest, NextResponse } from 'next/server';
import PizZip from 'pizzip';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Filling a template: generate-fill-pdf, generation-status and download-filled,
 * against a real (in-memory) MongoDB. Storage, converters and Redis are faked.
 */
const mocks = vi.hoisted(() => {
  // jobStore refuses to load without these
  process.env.UPSTASH_REDIS_REST_URL ||= 'https://fake-upstash.test';
  process.env.UPSTASH_REDIS_REST_TOKEN ||= 'token';
  return {
  session: null as null | { user: { id: string; email: string; role?: string } },
  redis: new Map<string, unknown>(),
  redisDown: false,
  uploads: [] as Array<{ folder: string; type?: string; text?: string }>,
  after: [] as Array<() => unknown>,
  limited: false,
  };
});
vi.mock('@upstash/redis', () => ({
  // Stores values as objects, like the real client's JSON (de)serialisation
  Redis: class {
    async get(k: string) {
      if (mocks.redisDown) throw new Error('fetch failed (upstash)');
      return mocks.redis.get(k) ?? null;
    }
    async set(k: string, v: unknown) {
      if (mocks.redisDown) throw new Error('fetch failed (upstash)');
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
vi.mock('@/lib/ratelimit', () => ({
  checkRateLimit: vi.fn(async () => (mocks.limited ? NextResponse.json({ success: false }, { status: 429 }) : null)),
  getClientIdentifier: () => '203.0.113.9',
  generationRateLimit: {},
}));
vi.mock('@/lib/storage', () => ({
  resolveStorageProviderName: () => 'cloudinary',
  deleteFile: vi.fn(async () => undefined),
  uploadFile: vi.fn(async (buf: Buffer, folder: string, type?: string) => {
    let text: string | undefined;
    try {
      text = new PizZip(buf).file('word/document.xml')?.asText();
    } catch {
      /* not a docx */
    }
    mocks.uploads.push({ folder, type, text });
    return `https://res.cloudinary.com/test/raw/upload/${folder}/file-${mocks.uploads.length}`;
  }),
}));
vi.mock('@/lib/documents/convert', () => ({
  ConversionError: class extends Error {
    attempts = [];
  },
  docxToPdf: vi.fn(async () => ({ pdf: Buffer.from('%PDF-1.4 fake'), provider: 'libreoffice' })),
}));
vi.mock('@/lib/documents/fileUrls', async (orig) => ({
  ...(await orig<typeof import('@/lib/documents/fileUrls')>()),
  fetchTrustedFile: vi.fn(async () => ({ buffer: docx('Name: {{Full Name}}'), contentType: null })),
}));

import DynamicTemplate from '@/models/DynamicTemplate';
import User from '@/models/User';
import GeneratedFile from '@/models/GeneratedFile';
import { POST as generate } from '@/app/api/templates/generate-fill-pdf/route';
import { GET as status } from '@/app/api/templates/generation-status/[jobId]/route';
import { POST as downloadFilled } from '@/app/api/templates/download-filled/route';
import { GET as getTemplate } from '@/app/api/templates/[id]/route';

function docx(body: string): Buffer {
  const zip = new PizZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types/>');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document><w:body><w:p><w:r><w:t>${body}</w:t></w:r></w:p></w:body></w:document>`);
  return zip.generate({ type: 'nodebuffer' });
}

const post = (url: string, body: unknown) =>
  new NextRequest(`http://localhost${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const get = (url: string) => new NextRequest(`http://localhost${url}`);
const statusOf = (jobId: string) => status(get(`/api/templates/generation-status/${jobId}`), { params: Promise.resolve({ jobId }) });

let mongo: MongoMemoryServer;
let alice: { id: string; email: string };
let bob: { id: string; email: string };

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('tplfill');
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

async function makeTemplate(over: Record<string, unknown> = {}) {
  const id = new mongoose.Types.ObjectId().toString();
  await DynamicTemplate.create({
    id,
    name: 'Lab cover',
    description: 'cover',
    category: 'lab-manual',
    pdfUrl: 'https://res.cloudinary.com/test/raw/upload/t.pdf',
    wordUrl: 'https://res.cloudinary.com/test/raw/upload/t.docx',
    placeholders: ['Full Name'],
    createdBy: 'someone',
    isPublic: true,
    ...over,
  });
  return id;
}

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  mocks.redis.clear();
  mocks.redisDown = false;
  mocks.uploads.length = 0;
  mocks.after.length = 0;
  mocks.limited = false;
  const a = await User.create({ name: 'Alice', email: 'alice@example.com' });
  const b = await User.create({ name: 'Bob', email: 'bob@example.com' });
  alice = { id: a._id.toString(), email: a.email };
  bob = { id: b._id.toString(), email: b.email };
  mocks.session = { user: alice };
});

describe('generate-fill-pdf + generation-status', () => {
  it('fills a free template, escapes XML, and only the starter can read the job', async () => {
    const templateId = await makeTemplate();
    const res = await generate(post('/api/templates/generate-fill-pdf', { templateId, formData: { 'Full Name': 'A & <B>' } }));
    expect(res.status).toBe(200);
    const { jobId } = await res.json();
    expect(mocks.uploads[0].text).toContain('Name: A &amp; &lt;B&gt;');
    for (const fn of mocks.after) await fn();
    const done = await (await statusOf(jobId)).json();
    expect(done).toMatchObject({ status: 'completed', progress: 100 });
    // Both files hold the user's details: recorded for deletion about a day later
    const recs = await GeneratedFile.find().lean();
    expect(recs.map((r) => r.url).sort()).toEqual([done.wordUrl, done.pdfUrl].sort());
    for (const r of recs) {
      expect(r).toMatchObject({ kind: 'filled', userId: alice.id, folder: `filled-documents/${jobId}` });
      expect(r.deleteAfter.getTime()).toBeGreaterThan(Date.now() + 23 * 60 * 60 * 1000);
    }

    mocks.session = { user: bob };
    expect((await statusOf(jobId)).status).toBe(404);
    mocks.session = null;
    expect((await statusOf(jobId)).status).toBe(404);
  });

  it('refuses a paid template without a payment (402) and never uploads', async () => {
    const templateId = await makeTemplate({ isPaid: true, price: 49 });
    const res = await generate(post('/api/templates/generate-fill-pdf', { templateId, formData: { 'Full Name': 'x' }, paymentRef: 'made-up' }));
    expect(res.status).toBe(402);
    expect(mocks.uploads).toHaveLength(0);
  });

  it('lets the creator fill their own paid template without paying, and tells the fill page', async () => {
    const templateId = await makeTemplate({ isPaid: true, price: 49, createdByUserId: alice.id, createdByEmail: alice.email });
    const res = await generate(post('/api/templates/generate-fill-pdf', { templateId, formData: { 'Full Name': 'Alice' } }));
    expect(res.status).toBe(200);
    expect(mocks.uploads[0].text).toContain('Name: Alice');
    const meta = async () => (await (await getTemplate(get(`/api/templates/${templateId}`), { params: Promise.resolve({ id: templateId }) })).json()).template;
    expect((await meta()).isOwner).toBe(true);
    mocks.session = { user: bob };
    expect((await meta()).isOwner).toBe(false);
    expect((await generate(post('/api/templates/generate-fill-pdf', { templateId, formData: { 'Full Name': 'Bob' } }))).status).toBe(402);
  });
  it('refuses oversized form data', async () => {
    const templateId = await makeTemplate();
    const res = await generate(post('/api/templates/generate-fill-pdf', { templateId, formData: { 'Full Name': 'x'.repeat(200_000) } }));
    expect(res.status).toBe(413);
    expect(mocks.uploads).toHaveLength(0);
  });

  it('does not let another user fill a private template', async () => {
    const templateId = await makeTemplate({ isPublic: false, createdByUserId: alice.id, createdByEmail: alice.email });
    mocks.session = { user: bob };
    const res = await generate(post('/api/templates/generate-fill-pdf', { templateId, formData: { 'Full Name': 'x' } }));
    expect(res.status).toBe(404);
    expect(mocks.uploads).toHaveLength(0);
    // The owner still can
    mocks.session = { user: alice };
    expect((await generate(post('/api/templates/generate-fill-pdf', { templateId, formData: { 'Full Name': 'x' } }))).status).toBe(200);
  });

  it('fails the request instead of handing out a job id that was never saved', async () => {
    const templateId = await makeTemplate();
    mocks.redisDown = true;
    const res = await generate(post('/api/templates/generate-fill-pdf', { templateId, formData: { 'Full Name': 'x' } }));
    expect(res.status).toBe(503);
  });

  it('reports a job store outage as 503 without naming environment variables (not as "expired")', async () => {
    mocks.redisDown = true;
    const res = await statusOf('11111111-1111-4111-8111-111111111111');
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(JSON.stringify(body)).not.toMatch(/UPSTASH|environment/i);
  });

  it('reports a job stuck in processing past the function time limit as failed', async () => {
    const jobId = '22222222-2222-4222-8222-222222222222';
    mocks.redis.set(`job:${jobId}`, { jobId, userId: alice.id, wordUrl: 'https://res.cloudinary.com/test/raw/upload/w.docx', status: 'processing', createdAt: Date.now() - 10 * 60_000 });
    const body = await (await statusOf(jobId)).json();
    expect(body.status).toBe('failed');
    expect(body.wordUrl).toBeTruthy();
  });
});

describe('download-filled', () => {
  it('is rate limited', async () => {
    mocks.limited = true;
    const res = await downloadFilled(post('/api/templates/download-filled', { fileUrl: 'https://res.cloudinary.com/test/raw/upload/t.docx', formData: { a: 'b' } }));
    expect(res.status).toBe(429);
    expect(mocks.uploads).toHaveLength(0);
  });

  it('refuses to fill a paid template someone else owns (no payment bypass)', async () => {
    await makeTemplate({ isPaid: true, price: 49, createdByUserId: bob.id, wordUrl: 'https://res.cloudinary.com/test/raw/upload/paid.docx' });
    const res = await downloadFilled(post('/api/templates/download-filled', { fileUrl: 'https://res.cloudinary.com/test/raw/upload/paid.docx', formData: { 'Full Name': 'Alice' } }));
    expect(res.status).toBe(403);
    expect(mocks.uploads).toHaveLength(0);
  });
  it('still lets a creator preview their own template file, and a fresh upload', async () => {
    await makeTemplate({ isPaid: true, price: 49, createdByUserId: alice.id, wordUrl: 'https://res.cloudinary.com/test/raw/upload/mine.docx' });
    const own = await downloadFilled(post('/api/templates/download-filled', { fileUrl: 'https://res.cloudinary.com/test/raw/upload/mine.docx', formData: { 'Full Name': 'Alice' } }));
    expect(own.status).toBe(200);
    const draft = await downloadFilled(post('/api/templates/download-filled', { fileUrl: 'https://res.cloudinary.com/test/raw/upload/draft.docx', formData: { 'Full Name': 'Alice' } }));
    expect(draft.status).toBe(200);
    const { downloadUrl } = await draft.json();
    expect(await GeneratedFile.findOne({ url: downloadUrl }).lean()).toMatchObject({ kind: 'filled', userId: alice.id });
  });
  it('refuses oversized form data', async () => {
    const res = await downloadFilled(post('/api/templates/download-filled', { fileUrl: 'https://res.cloudinary.com/test/raw/upload/t.docx', formData: { a: 'x'.repeat(200_000) } }));
    expect(res.status).toBe(413);
    expect(mocks.uploads).toHaveLength(0);
  });
});
