import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import PizZip from 'pizzip';
import { Document, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makePng } from '../../../../../scripts/test-corpus/cases';
import { storyText } from '../../../../../scripts/test-corpus/checks';

/**
 * Template engines, field types, photos and versions through the API: create → GET → edit →
 * generate-fill-pdf (converter mocked) → the stored filled .docx. Real MongoDB (in memory);
 * storage, converter, Redis and Razorpay faked.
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
vi.mock('@/lib/ratelimit', () => ({ checkRateLimit: vi.fn(async () => null), getClientIdentifier: () => '203.0.113.9', generationRateLimit: {}, orderCreationRateLimit: {} }));
vi.mock('@/lib/storage', () => ({
  resolveStorageProviderName: () => 'cloudinary',
  deleteFile: vi.fn(async () => undefined),
  uploadFile: vi.fn(async (buf: Buffer, folder: string) => {
    const url = `https://files.test/${folder}/${mocks.files.size}.bin`;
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
vi.mock('@/lib/payments/razorpayApi', () => ({
  createPaymentLink: vi.fn(async (input: { amount: number; referenceId: string }) => ({ id: `plink_${input.referenceId}`, short_url: 'https://rzp.io/i/x', status: 'created', amount: input.amount, amount_paid: 0, reference_id: input.referenceId })),
  fetchPaymentLink: vi.fn(),
  cancelPaymentLink: vi.fn(),
}));

import User from '@/models/User';
import Payment from '@/models/Payment';
import TemplateVersion from '@/models/TemplateVersion';
import DynamicTemplate from '@/models/DynamicTemplate';
import { POST as createRoute } from '@/app/api/templates/create/route';
import { GET as getRoute, PUT as putRoute } from '@/app/api/templates/[id]/route';
import { POST as updateFile } from '@/app/api/templates/[id]/update-file/route';
import { POST as generate } from '@/app/api/templates/generate-fill-pdf/route';
import { POST as downloadFilled } from '@/app/api/templates/download-filled/route';
import { POST as extract } from '@/app/api/extract-placeholders/route';
import { POST as uploadPhoto } from '@/app/api/templates/upload-photo/route';
import { POST as checkout } from '@/app/api/checkout/template/route';

let mongo: MongoMemoryServer;
const json = (url: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

const p = (...runs: string[]) => new Paragraph({ children: runs.map((r) => new TextRun(r)) });
const cell = (text: string) => new TableCell({ children: [p(text)], width: { size: 3000, type: WidthType.DXA } });
const labDoc = (title = 'Lab file') =>
  Packer.toBuffer(
    new Document({
      sections: [{
        children: [
          p(`${title} of {{Name}}, {{Branch}}`),
          p('{{#Girls}}Girls’ hostel{{/Girls}}{{^Girls}}Boys’ hostel{{/Girls}}'),
          new Table({ rows: [new TableRow({ children: [cell('No'), cell('Experiment')] }), new TableRow({ children: [cell('{{#Experiments}}{{No}}'), cell('{{Title}}{{/Experiments}}')] })] }),
        ],
      }],
    })
  );
const plainDoc = (text: string) => Packer.toBuffer(new Document({ sections: [{ children: [p(text)] }] }));
const rowsOf = (buf: Buffer) => (new PizZip(buf).file('word/document.xml')!.asText().match(/<w:tr[\s>]/g) ?? []).length;
const bodyText = (buf: Buffer) => storyText(buf, /^word\/document\.xml$/);

let owner: { _id: mongoose.Types.ObjectId; email: string; name: string };
let buyer: { _id: mongoose.Types.ObjectId; email: string; name: string };
const as = (u: typeof owner) => (mocks.session = { user: { id: u._id.toString(), email: u.email, name: u.name } });

async function upload(buf: Buffer, name = 'upload') {
  const url = `https://files.test/raw-templates/${name}-${mocks.files.size}.docx`;
  mocks.files.set(url, buf);
  return url;
}
async function createTemplate(body: Record<string, unknown>) {
  const res = await createRoute(json('/api/templates/create', 'POST', { templateName: 'Lab', wordContent: { paragraphs: [], tables: [] }, isPublic: true, ...body }));
  const data = await res.json();
  expect(res.status, JSON.stringify(data)).toBe(200);
  return data.templateId as string;
}
async function getTemplate(id: string) {
  return (await (await getRoute(json(`/api/templates/${id}`, 'GET'), params(id))).json()).template;
}
async function gen(body: Record<string, unknown>) {
  const res = await generate(json('/api/templates/generate-fill-pdf', 'POST', body));
  return { status: res.status, body: await res.json() };
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('tplengines');
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});
beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  await TemplateVersion.syncIndexes();
  mocks.files.clear();
  mocks.redis.clear();
  mocks.after.length = 0;
  mocks.converted.length = 0;
  owner = await User.create({ name: 'Owner', email: 'owner@test.dev', upiId: 'owner@upi' });
  buyer = await User.create({ name: 'Buyer', email: 'buyer@test.dev' });
  as(owner);
});

const experiments = [
  { No: '1', Title: 'Ohm’s law' },
  { No: '2', Title: 'Kirchhoff' },
  { No: '3', Title: 'Thevenin' },
  { No: '4', Title: 'Norton' },
];

describe('Advanced templates through the API', () => {
  it('extract-placeholders suggests the engine, returns typed fields, and accepts an engine', async () => {
    const fileUrl = await upload(await labDoc());
    const res = await extract(json('/api/extract-placeholders', 'POST', { fileUrl }));
    const data = await res.json();
    expect(data).toMatchObject({ success: true, engine: 'docxtemplater', suggestedEngine: 'docxtemplater' });
    expect(data.fields.map((f: { name: string; type: string }) => [f.name, f.type])).toEqual([['Name', 'text'], ['Branch', 'text'], ['Girls', 'yesno'], ['Experiments', 'list']]);
    const classic = await (await extract(json('/api/extract-placeholders', 'POST', { fileUrl, engine: 'classic' }))).json();
    expect(classic.engine).toBe('classic');
    expect(classic.fields.every((f: { type: string }) => f.type === 'text')).toBe(true);
    const broken = await upload(await plainDoc('{{#Experiments}}{{Title}}'));
    const bad = await extract(json('/api/extract-placeholders', 'POST', { fileUrl: broken }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).problems).toEqual(['"{{#Experiments}}" has no closing "{{/Experiments}}".']);
  });

  it('create with Advanced → GET fields with the list → generate fills one row per item', async () => {
    const pdfUrl = await upload(await labDoc());
    const fields = [
      { name: 'Name', label: 'Full name', type: 'text', required: true, help: 'As on your ID card' },
      { name: 'Branch', type: 'dropdown', required: true, options: ['CSE', 'ECE'] },
      { name: 'Girls', label: 'Girls’ hostel', type: 'yesno', required: false },
      { name: 'Experiments', type: 'list', required: true, fields: [{ name: 'No', type: 'number', required: true }, { name: 'Title', type: 'text', required: true }] },
    ];
    const id = await createTemplate({ pdfUrl, engine: 'docxtemplater', fields });
    const t = await getTemplate(id);
    expect(t.engine).toBe('docxtemplater');
    expect(t.currentVersion).toBe(1);
    expect(t.fields[0]).toEqual({ name: 'Name', label: 'Full name', type: 'text', required: true, help: 'As on your ID card' });
    expect(t.fields[3]).toMatchObject({ name: 'Experiments', type: 'list', fields: [{ name: 'No', type: 'number' }, { name: 'Title', type: 'text' }] });
    expect(t.placeholders).toEqual(['Name', 'Branch', 'Girls', 'Experiments']);
    expect(t.versions).toEqual([expect.objectContaining({ n: 1, engine: 'docxtemplater' })]);
    // Creating a template also schedules its page-1 preview; only the fill matters here
    mocks.after.length = 0;
    mocks.converted.length = 0;
    const { status, body } = await gen({ templateId: id, formData: { Name: 'Riya', Branch: 'CSE', Girls: true, Experiments: experiments } });
    expect(status, JSON.stringify(body)).toBe(200);
    const stored = mocks.files.get(body.wordUrl)!;
    expect(rowsOf(stored)).toBe(1 + experiments.length);
    const text = bodyText(stored);
    expect(text).toContain('Lab file of Riya, CSE');
    expect(text).toContain('Girls’ hostel');
    expect(text).not.toContain('Boys’ hostel');
    for (const e of experiments) expect(text).toContain(e.Title);
    for (const fn of mocks.after) await fn();
    expect(mocks.converted[0].equals(stored)).toBe(true);
  });

  it('refuses form data that does not fit the fields (400, problems listed)', async () => {
    const id = await createTemplate({ pdfUrl: await upload(await labDoc()), fields: [
      { name: 'Name', type: 'text', required: true, pattern: '[A-Za-z ]+' },
      { name: 'Branch', type: 'dropdown', required: true, options: ['CSE', 'ECE'] },
      { name: 'Girls', type: 'yesno', required: false },
      { name: 'Experiments', type: 'list', required: true, fields: [{ name: 'No', type: 'number', required: true }, { name: 'Title', type: 'text', required: true }] },
    ] });
    mocks.after.length = 0; // the page-1 preview scheduled by create
    const tooMany = Array.from({ length: 51 }, (_, i) => ({ No: String(i), Title: 't' }));
    const { status, body } = await gen({ templateId: id, formData: { Name: 'R2D2', Branch: 'ME', Girls: 'maybe', Experiments: tooMany } });
    expect(status).toBe(400);
    expect(body.problems).toEqual(expect.arrayContaining(['Name is not in the expected format', 'Branch: choose one of the options', 'Girls: choose yes or no', 'Experiments: at most 50 rows']));
    const rowErr = await gen({ templateId: id, formData: { Name: 'Riya', Branch: 'CSE', Experiments: [{ No: 'one', Title: ['x'] }] } });
    expect(rowErr.body.problems).toEqual(['Experiments row 1: No: enter a number', 'Experiments row 1: Title: expected text']);
    expect(mocks.after).toHaveLength(0);
  });

  it('switching the engine on edit re-checks the stored file and refuses on errors', async () => {
    // Standard accepts stray braces; Advanced does not
    const id = await createTemplate({ pdfUrl: await upload(await plainDoc('{{Name}} and {{Broken')) });
    expect((await getTemplate(id)).engine).toBe('classic');
    const res = await putRoute(json(`/api/templates/${id}`, 'PUT', { engine: 'docxtemplater' }), params(id));
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.problems).toEqual(['"{{Broken" has no closing "}}".']);
    expect(await DynamicTemplate.findOne({ id }).lean()).toMatchObject({ engine: 'classic', currentVersion: 1 });

    const ok = await createTemplate({ pdfUrl: await upload(await labDoc()), engine: 'classic' });
    const before = await getTemplate(ok);
    expect(before.engine).toBe('classic');
    expect(before.fields.map((f: { name: string }) => f.name)).toEqual(['Name', 'Branch', 'No', 'Title']);
    const put = await putRoute(json(`/api/templates/${ok}`, 'PUT', { engine: 'docxtemplater' }), params(ok));
    expect(put.status, JSON.stringify(await put.clone().json())).toBe(200);
    const after = await getTemplate(ok);
    expect(after).toMatchObject({ engine: 'docxtemplater', currentVersion: 2 });
    expect(after.fields.map((f: { type: string }) => f.type)).toEqual(['text', 'text', 'yesno', 'list']);
    expect(after.versions.map((v: { n: number; engine: string }) => [v.n, v.engine])).toEqual([[2, 'docxtemplater'], [1, 'classic']]);
  });

  it('download-filled (Try a sample) uses the engine chosen on the page', async () => {
    const fileUrl = await upload(await labDoc());
    const formData = { Name: 'Riya', Experiments: experiments.slice(0, 2) };
    const adv = await (await downloadFilled(json('/api/templates/download-filled', 'POST', { fileUrl, formData, engine: 'docxtemplater' }))).json();
    expect(rowsOf(mocks.files.get(adv.downloadUrl)!)).toBe(3);
    const std = await (await downloadFilled(json('/api/templates/download-filled', 'POST', { fileUrl, formData, engine: 'classic' }))).json();
    expect(bodyText(mocks.files.get(std.downloadUrl)!)).toContain('{{#Experiments}}');
  });

  it('a photo field: upload, then the filled document has the photo in the placeholder picture', async () => {
    const doc = await Packer.toBuffer(new Document({ sections: [{ children: [
      p('{{Name}}'),
      new Paragraph({ children: [new ImageRun({ type: 'png', data: makePng(30, 40), transformation: { width: 90, height: 120 }, altText: { name: 'photo', description: '{{Photo}}', title: 'Photo' } })] }),
    ] }] }));
    const id = await createTemplate({ pdfUrl: await upload(doc) });
    const t = await getTemplate(id);
    expect(t.fields).toEqual([expect.objectContaining({ name: 'Name', type: 'text' }), expect.objectContaining({ name: 'Photo', type: 'photo' })]);

    const photo = makePng(300, 300);
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(photo)], { type: 'image/png' }), 'me.png');
    const up = await (await uploadPhoto(new NextRequest('http://localhost/api/templates/upload-photo', { method: 'POST', body: form }))).json();
    expect(up.success).toBe(true);
    const bad = new FormData();
    bad.append('file', new Blob([new TextEncoder().encode('<svg></svg>')], { type: 'image/png' }), 'x.png');
    expect((await uploadPhoto(new NextRequest('http://localhost/api/templates/upload-photo', { method: 'POST', body: bad }))).status).toBe(400);

    // Not our storage: refused
    expect((await gen({ templateId: id, formData: { Name: 'Riya', Photo: 'https://evil.test/p.png' } })).status).toBe(400);
    const { status, body } = await gen({ templateId: id, formData: { Name: 'Riya', Photo: up.url } });
    expect(status, JSON.stringify(body)).toBe(200);
    const zip = new PizZip(mocks.files.get(body.wordUrl)!);
    const xml = zip.file('word/document.xml')!.asText();
    const rId = /r:embed="([^"]+)"/.exec(xml)![1];
    const rels = zip.file('word/_rels/document.xml.rels')!.asText();
    const target = new RegExp(`Id="${rId}"[^>]*Target="([^"]+)"`).exec(rels)![1];
    expect(Buffer.from(zip.file(`word/${target}`)!.asUint8Array()).equals(photo)).toBe(true);
    // Square photo into a 3:4 frame: top and bottom kept, sides cropped
    expect(xml).toMatch(/<a:srcRect l="12500" r="12500"\/>/);
  });

  it('a paid purchase stays on the version it was bought at after the creator publishes version 2', async () => {
    const id = await createTemplate({ pdfUrl: await upload(await plainDoc('Version one for {{Name}}')), isPaid: true, price: 49 });
    as(buyer);
    const res = await checkout(json('/api/checkout/template', 'POST', { idempotencyKey: 'key-12345678', templateId: id, formData: { Name: 'Riya' } }));
    const co = await res.json();
    expect(res.status, JSON.stringify(co)).toBe(200);
    const payment = await Payment.findOne({ referenceId: co.referenceId }).lean<{ template: { versionN: number } }>();
    expect(payment!.template.versionN).toBe(1);
    await Payment.updateOne({ referenceId: co.referenceId }, { status: 'paid' });

    // The creator replaces the file: version 2
    as(owner);
    mocks.files.set('https://files.test/raw-templates/v2.docx', await plainDoc('Version two for {{Name}} at {{College}}'));
    const up = await updateFile(json(`/api/templates/${id}/update-file`, 'POST', { fileUrl: 'https://files.test/raw-templates/v2.docx' }), params(id));
    expect((await up.json()).currentVersion).toBe(2);
    expect((await getTemplate(id)).versions.map((v: { n: number }) => v.n)).toEqual([2, 1]);

    as(buyer);
    const paid = await gen({ templateId: id, formData: {}, paymentRef: co.referenceId });
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(bodyText(mocks.files.get(paid.body.wordUrl)!)).toBe('Version one for Riya');

    // The creator (free) gets the current version
    as(owner);
    const free = await gen({ templateId: id, formData: { Name: 'Riya', College: 'IIT' } });
    expect(bodyText(mocks.files.get(free.body.wordUrl)!)).toBe('Version two for Riya at IIT');
  });

  it('checkout refuses details that do not fit the fields', async () => {
    const id = await createTemplate({ pdfUrl: await upload(await plainDoc('{{Name}}')), isPaid: true, price: 49 });
    as(buyer);
    const res = await checkout(json('/api/checkout/template', 'POST', { idempotencyKey: 'key-abcdefgh', templateId: id, formData: {} }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Name is required/);
  });

  it('an older template without versions or fields acts as version 1 from its placeholders', async () => {
    const wordUrl = await upload(await plainDoc('Hello {{Name}}'));
    await DynamicTemplate.collection.insertOne({ id: 'legacy', name: 'Old', description: 'd', category: 'other', pdfUrl: wordUrl, wordUrl, placeholders: ['Name'], formSchema: [], createdBy: owner.email, createdByEmail: owner.email, createdByUserId: owner._id, isPublic: true, createdByType: 'user' });
    const t = await getTemplate('legacy');
    expect(t).toMatchObject({ engine: 'classic', currentVersion: 1, fields: [{ name: 'Name', type: 'text', required: true }] });
    expect(t.versions).toEqual([{ n: 1, engine: 'classic', createdAt: null }]);
    const { body } = await gen({ templateId: 'legacy', formData: { name: 'Riya' } });
    expect(bodyText(mocks.files.get(body.wordUrl)!)).toBe('Hello Riya');
    // Editing the fields stores the old state as version 1 and the new one as 2
    const put = await putRoute(json('/api/templates/legacy', 'PUT', { fields: [{ name: 'Name', label: 'Your name', type: 'text', required: true }] }), params('legacy'));
    expect(put.status).toBe(200);
    const versions = await TemplateVersion.find({ templateId: 'legacy' }).sort({ n: 1 }).lean();
    expect(versions.map((v) => [v.n, v.fields[0].label])).toEqual([[1, 'Name'], [2, 'Your name']]);
  });
});
