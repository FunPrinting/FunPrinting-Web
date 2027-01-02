import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest, NextResponse } from 'next/server';
import PizZip from 'pizzip';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  session: null as null | { user: { id?: string; email: string; name?: string; role?: string } },
  files: new Map<string, Buffer>(),
  uploads: [] as string[],
  limited: false,
}));
vi.mock('next-auth', () => ({ getServerSession: vi.fn(async () => mocks.session) }));
vi.mock('@/lib/storage', () => ({
  uploadFile: vi.fn(async (_b: Buffer, folder: string) => {
    const url = `https://files.test/${folder}/${mocks.uploads.length}.docx`;
    mocks.uploads.push(url);
    return url;
  }),
}));
vi.mock('@/lib/documents/fileUrls', async () => {
  const actual = await vi.importActual<typeof import('@/lib/documents/fileUrls')>('@/lib/documents/fileUrls');
  return {
    ...actual,
    isTrustedFileUrl: (u: unknown) => typeof u === 'string' && u.startsWith('https://files.test/'),
    fetchTrustedFile: vi.fn(async (u: string) => {
      const b = mocks.files.get(u);
      if (!b) throw new actual.FileFetchError('That file is not from our storage', 400);
      return { buffer: b, contentType: 'application/octet-stream' };
    }),
  };
});
vi.mock('@/lib/ratelimit', () => ({
  checkRateLimit: vi.fn(async () => (mocks.limited ? NextResponse.json({ success: false, error: 'Too many requests' }, { status: 429 }) : null)),
  getClientIdentifier: () => '203.0.113.9',
  generationRateLimit: {},
}));

import User from '@/models/User';
import DynamicTemplate from '@/models/DynamicTemplate';
import { POST as createRoute } from '@/app/api/templates/create/route';
import { GET as getRoute, PUT as putRoute } from '@/app/api/templates/[id]/route';
import { POST as updateFileRoute } from '@/app/api/templates/[id]/update-file/route';

let mongo: MongoMemoryServer;
const req = (url: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

function docx(text: string): Buffer {
  const zip = new PizZip();
  zip.file('[Content_Types].xml', '<Types/>');
  zip.file('word/document.xml', `<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`);
  return zip.generate({ type: 'nodebuffer' });
}
const signIn = (email: string) => (mocks.session = { user: { email, name: email } });

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('templates');
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  vi.stubEnv('ADMIN_EMAILS', 'admin@test.dev');
  mocks.session = null;
  mocks.files.clear();
  mocks.uploads.length = 0;
  mocks.limited = false;
  await User.deleteMany({});
  await DynamicTemplate.deleteMany({});
  await User.create([
    { name: 'Owner', email: 'owner@test.dev', upiId: 'owner@upi' },
    { name: 'Other', email: 'other@test.dev' },
  ]);
  mocks.files.set('https://files.test/raw/a.docx', docx('Hello {{Full Name}}'));
  mocks.files.set('https://files.test/raw/not-docx.pdf', Buffer.from('%PDF-1.4 not a docx'));
});

const createBody = (over: Record<string, unknown> = {}) => ({
  templateName: 'Lab file',
  description: 'desc',
  category: 'report',
  pdfUrl: 'https://files.test/raw/a.docx',
  wordContent: { paragraphs: [], tables: [] },
  placeholders: ['Full Name'],
  isPublic: true,
  ...over,
});

async function create(over: Record<string, unknown> = {}) {
  signIn('owner@test.dev');
  const res = await createRoute(req('/api/templates/create', 'POST', createBody(over)));
  return { res, data: await res.json() };
}

describe('GET /api/templates/[id]', () => {
  it('does not give the original Word file (pdfUrl) of a paid public template to other users', async () => {
    const { data } = await create({ isPaid: true, price: 49 });
    expect(data.success).toBe(true);
    signIn('other@test.dev');
    const res = await getRoute(req(`/api/templates/${data.templateId}`, 'GET'), ctx(data.templateId));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.template.wordUrl).toBeUndefined();
    expect(body.template.pdfUrl).toBeUndefined();
    // Signed out too
    mocks.session = null;
    const anon = await (await getRoute(req(`/api/templates/${data.templateId}`, 'GET'), ctx(data.templateId))).json();
    expect(anon.template.pdfUrl).toBeUndefined();
    // The owner still gets it
    signIn('owner@test.dev');
    const own = await (await getRoute(req(`/api/templates/${data.templateId}`, 'GET'), ctx(data.templateId))).json();
    expect(own.template.pdfUrl).toBe('https://files.test/raw/a.docx');
  });
});

describe('POST /api/templates/create', () => {
  it('creates a template without a category (categories are no longer asked for)', async () => {
    const { res, data } = await create({ category: undefined });
    expect(res.status).toBe(200);
    const t = await DynamicTemplate.findOne({ id: data.templateId }).lean<{ category?: string }>();
    expect(t?.category).toBeUndefined();
  });
  it('rejects a paid price below ₹1 (it rounds to 0 paise and cannot be charged)', async () => {
    const { res } = await create({ isPaid: true, price: 0.004 });
    expect(res.status).toBe(400);
    expect(await DynamicTemplate.countDocuments()).toBe(0);
  });

  it('rejects placeholders that are not short strings', async () => {
    for (const placeholders of [[{ $gt: '' }], ['x'.repeat(500)], Array.from({ length: 300 }, (_, i) => `f${i}`), 'Full Name']) {
      const { res } = await create({ placeholders });
      expect(res.status, JSON.stringify(placeholders).slice(0, 40)).toBe(400);
    }
    expect(await DynamicTemplate.countDocuments()).toBe(0);
  });

  it('keeps a "__proto__" placeholder in the form schema', async () => {
    const { data } = await create({ placeholders: ['__proto__', 'Full Name'] });
    const t = await DynamicTemplate.findOne({ id: data.templateId }).lean<{ formSchema: { key: string }[] }>();
    expect(t!.formSchema.map((f) => f.key)).toEqual(['__proto__', 'Full Name']);
  });

  it('rejects a description over 500 characters, like the edit route', async () => {
    const { res } = await create({ description: 'd'.repeat(5000) });
    expect(res.status).toBe(400);
  });

  it('fails instead of silently saving an empty generated document when the uploaded file is unusable', async () => {
    for (const pdfUrl of ['https://files.test/raw/not-docx.pdf', 'https://evil.example/x.docx']) {
      const { res } = await create({ pdfUrl });
      expect(res.status, pdfUrl).toBe(400);
    }
    expect(await DynamicTemplate.countDocuments()).toBe(0);
    expect(mocks.uploads).toHaveLength(0);
  });

  it('returns 400 (not 500) when wordContent has the wrong shape and no file is given', async () => {
    const { res } = await create({ pdfUrl: undefined, wordContent: { paragraphs: 'nope' } });
    expect(res.status).toBe(400);
  });

  it('is rate limited', async () => {
    mocks.limited = true;
    const { res } = await create();
    expect(res.status).toBe(429);
    expect(await DynamicTemplate.countDocuments()).toBe(0);
  });
});

describe('PUT /api/templates/[id]', () => {
  it('rejects a price below ₹1', async () => {
    const { data } = await create();
    const res = await putRoute(req(`/api/templates/${data.templateId}`, 'PUT', { isPaid: true, price: 0.5 }), ctx(data.templateId));
    expect(res.status).toBe(400);
  });

  it('rejects malformed placeholders and formSchema instead of storing them', async () => {
    const { data } = await create();
    for (const body of [{ placeholders: [{ a: 1 }] }, { placeholders: 'x' }, { formSchema: [{ key: 'Full Name', required: 'no', big: 'x'.repeat(10) }] }, { formSchema: 'x' }]) {
      const res = await putRoute(req(`/api/templates/${data.templateId}`, 'PUT', body), ctx(data.templateId));
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    const t = await DynamicTemplate.findOne({ id: data.templateId }).lean<{ placeholders: string[] }>();
    expect(t!.placeholders).toEqual(['Full Name']);
  });

  it('still lets another user not edit it', async () => {
    const { data } = await create();
    signIn('other@test.dev');
    const res = await putRoute(req(`/api/templates/${data.templateId}`, 'PUT', { isPublic: false }), ctx(data.templateId));
    expect(res.status).toBe(403);
  });
});

describe('POST /api/templates/[id]/update-file', () => {
  it('does not leak internal error messages', async () => {
    const { data } = await create();
    mocks.files.set('https://files.test/raw/broken.docx', Buffer.from('PK\x03\x04 definitely not a zip'));
    const res = await updateFileRoute(req(`/api/templates/${data.templateId}/update-file`, 'POST', { fileUrl: 'https://files.test/raw/broken.docx' }), ctx(data.templateId));
    const body = await res.json();
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(body.details).toBeUndefined();
  });

  it('is rate limited', async () => {
    const { data } = await create();
    mocks.limited = true;
    const res = await updateFileRoute(req(`/api/templates/${data.templateId}/update-file`, 'POST', { fileUrl: 'https://files.test/raw/a.docx' }), ctx(data.templateId));
    expect(res.status).toBe(429);
  });
});
