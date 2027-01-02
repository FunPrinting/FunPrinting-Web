import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest, NextResponse } from 'next/server';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Template previews: card preview (generateTemplatePreview) and live preview
 * (POST /api/templates/[id]/preview). Converter and storage are faked; MongoDB is real.
 */
const m = vi.hoisted(() => ({
  user: null as null | { id: string; email: string; role: string },
  limited: false,
  convertFails: false,
  filledWith: [] as Array<Record<string, unknown>>,
  uploads: [] as Array<{ folder: string; type?: string; bytes: number }>,
  deleted: [] as string[],
  seq: 0,
}));
vi.mock('next-auth', () => ({ getServerSession: vi.fn() }));
vi.mock('@/lib/auth', () => ({ authOptions: {} }));
vi.mock('@/lib/authz', async (orig) => {
  const actual = await orig<typeof import('@/lib/authz')>();
  return { ...actual, requireUser: vi.fn(async () => m.user ?? NextResponse.json({ error: 'Authentication required' }, { status: 401 })) };
});
vi.mock('@/lib/ratelimit', () => ({
  templatePreviewRateLimit: {},
  checkRateLimit: vi.fn(async () => (m.limited ? NextResponse.json({ success: false, error: 'Too many requests' }, { status: 429 }) : null)),
}));
vi.mock('@/lib/documents/templates', async (orig) => ({
  ...(await orig<typeof import('@/lib/documents/templates')>()),
  loadTemplateDocx: vi.fn(async (id: string) => ({ template: { id, name: 'T' }, docx: Buffer.from(`docx:${id}`) })),
}));
vi.mock('@/lib/docxProcessor', () => ({
  fillDocxTemplate: vi.fn(async (docx: Buffer, data: Record<string, unknown>) => {
    m.filledWith.push(data);
    return Buffer.concat([docx, Buffer.from(':filled')]);
  }),
}));
// The converter returns a real one-page PDF, so the real renderer (pdf.js + canvas) runs
vi.mock('@/lib/documents/convert', async (orig) => {
  const actual = await orig<typeof import('@/lib/documents/convert')>();
  return {
    ...actual,
    docxToPdf: vi.fn(async (docx: Buffer) => {
      if (m.convertFails) throw new actual.ConversionError('All PDF conversion services failed', [{ provider: 'gotenberg', error: 'down' }]);
      const doc = await PDFDocument.create();
      const page = doc.addPage([595, 842]);
      page.drawText(docx.toString().slice(0, 60), { x: 50, y: 780, size: 14, font: await doc.embedFont(StandardFonts.Helvetica) });
      return { pdf: Buffer.from(await doc.save()), provider: 'gotenberg' };
    }),
  };
});
vi.mock('@/lib/storage', () => ({
  uploadFile: vi.fn(async (buf: Buffer, folder: string, type?: string) => {
    m.uploads.push({ folder, type, bytes: buf.length });
    return `https://pub.r2.dev/${folder}/p${++m.seq}.png`;
  }),
  deleteFile: vi.fn(async (url: string) => {
    m.deleted.push(url);
  }),
}));

import { POST as preview } from '@/app/api/templates/[id]/preview/route';
import { generateTemplatePreview } from '@/lib/previews/templatePreview';
import { renderFirstPagePng } from '@/lib/previews/render';
import DynamicTemplate from '@/models/DynamicTemplate';

let mongo: MongoMemoryServer;
const owner = { id: '64b7f0c2a1e4d5f6a7b8c9d1', email: 'maker@example.com', role: 'customer' };
const other = { id: '64b7f0c2a1e4d5f6a7b8c9d2', email: 'someone@example.com', role: 'customer' };
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

const req = (id: string, body: unknown) =>
  preview(new NextRequest(`http://localhost/api/templates/${id}/preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

async function template(id: string, over: Record<string, unknown> = {}) {
  await DynamicTemplate.collection.insertOne({ id, name: 'Letter', isPublic: true, isPaid: false, price: 0, createdByType: 'user', createdByEmail: owner.email, createdBy: owner.email, wordUrl: 'https://pub.r2.dev/t.docx', pdfUrl: '', ...over });
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('previews');
  process.env.LOG_LEVEL = 'silent';
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  Object.assign(m, { user: other, limited: false, convertFails: false, seq: 0 });
  m.filledWith.length = 0;
  m.uploads.length = 0;
  m.deleted.length = 0;
});

describe('renderFirstPagePng', () => {
  it('renders page 1 about 600 px wide as a PNG', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    doc.addPage([595, 842]);
    const png = await renderFirstPagePng(Buffer.from(await doc.save()));
    expect(png.subarray(0, 4).equals(PNG_MAGIC)).toBe(true);
    // IHDR: width and height at bytes 16-23
    expect(png.readUInt32BE(16)).toBe(600);
    expect(png.readUInt32BE(20)).toBe(849);
  });
});

describe('card preview (generateTemplatePreview)', () => {
  it('stores a watermarked page-1 PNG and sets previewUrl; a new file replaces the old image', async () => {
    await template('tplCard');
    const url = await generateTemplatePreview('tplCard');
    expect(url).toMatch(/^https:\/\/pub\.r2\.dev\/templates\/previews\/tplCard\//);
    expect(m.uploads[0]).toMatchObject({ folder: 'templates/previews/tplCard', type: 'image/png' });
    expect((await DynamicTemplate.collection.findOne({ id: 'tplCard' }))!.previewUrl).toBe(url);
    const next = await generateTemplatePreview('tplCard');
    expect(next).not.toBe(url);
    expect(m.deleted).toEqual([url]);
  });

  it('a failing converter leaves the template without a preview and does not throw', async () => {
    await template('tplFail');
    m.convertFails = true;
    await expect(generateTemplatePreview('tplFail')).resolves.toBeNull();
    expect(m.uploads).toHaveLength(0);
    expect((await DynamicTemplate.collection.findOne({ id: 'tplFail' }))!.previewUrl).toBeUndefined();
  });
});

describe('POST /api/templates/[id]/preview', () => {
  it('returns the filled page 1 as a PNG, not stored', async () => {
    await template('tplLive');
    const res = await req('tplLive', { formData: { name: 'Asha' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toContain('no-store');
    const png = Buffer.from(await res.arrayBuffer());
    expect(png.subarray(0, 4).equals(PNG_MAGIC)).toBe(true);
    expect(png.readUInt32BE(16)).toBe(600);
    expect(m.filledWith).toEqual([{ name: 'Asha' }]);
    expect(m.uploads).toHaveLength(0);
  });

  it('paid templates can be previewed without buying (watermarked, page 1 only)', async () => {
    await template('tplPaid', { isPaid: true, price: 49 });
    expect((await req('tplPaid', { formData: {} })).status).toBe(200);
  });

  it('private templates: only the creator; others get 404', async () => {
    await template('tplPriv', { isPublic: false });
    expect((await req('tplPriv', { formData: {} })).status).toBe(404);
    m.user = owner;
    expect((await req('tplPriv', { formData: {} })).status).toBe(200);
  });

  it('needs sign-in, is rate limited, and reports a converter outage as 503', async () => {
    await template('tplErr');
    m.user = null;
    expect((await req('tplErr', { formData: {} })).status).toBe(401);
    m.user = other;
    m.limited = true;
    expect((await req('tplErr', { formData: {} })).status).toBe(429);
    m.limited = false;
    m.convertFails = true;
    expect((await req('tplErr', { formData: {} })).status).toBe(503);
    expect((await req('nope', { formData: {} })).status).toBe(404);
  });

  it('refuses oversized answers', async () => {
    await template('tplBig');
    expect((await req('tplBig', { formData: { a: 'x'.repeat(60 * 1024) } })).status).toBe(413);
  });
});
