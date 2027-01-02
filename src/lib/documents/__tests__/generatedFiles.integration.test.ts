import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Files made from customers' details: recorded on upload, the converter input is
 * deleted right away, and the cleanup cron deletes the rest when they expire,
 * unless an open print order still uses them. Storage is faked.
 */

const store = vi.hoisted(() => ({ files: new Set<string>(), deleted: [] as Array<[string, string | undefined]>, failDelete: new Set<string>(), seq: 0, render: { ok: true } }));
vi.mock('@/lib/storage', () => ({
  resolveStorageProviderName: () => 'r2',
  uploadFile: vi.fn(async (_b: Buffer, folder: string) => {
    const url = `https://pub.r2.dev/${folder}/document_${++store.seq}`;
    store.files.add(url);
    return url;
  }),
  deleteFile: vi.fn(async (id: string, provider?: string) => {
    if (store.failDelete.has(id)) throw new Error('storage down');
    store.deleted.push([id, provider]);
    store.files.delete(id);
  }),
}));
vi.mock('@/lib/renderPdfService', () => ({
  convertDocxToPdfSync: vi.fn(async (url: string) => {
    expect(store.files.has(url)).toBe(true); // the service downloads it
    return store.render.ok ? { success: true, pdfBuffer: Buffer.from('%PDF-1.4' + 'x'.repeat(200)).toString('base64') } : { success: false, error: 'render down' };
  }),
}));

import GeneratedFile from '@/models/GeneratedFile';
import Order from '@/models/Order';
import { uploadGeneratedFile, FILLED_TTL_MS } from '@/lib/documents/generatedFiles';
import { docxToPdf } from '@/lib/documents/convert';
import { GET as cleanup } from '@/app/api/cron/cleanup-files/route';

let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('genfiles');
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});
beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  store.files.clear();
  store.deleted.length = 0;
  store.failDelete.clear();
  store.render.ok = true;
  vi.stubEnv('CRON_SECRET', 'cron-secret-test');
});

const cron = (auth = 'Bearer cron-secret-test') => cleanup(new NextRequest('http://localhost/api/cron/cleanup-files', { headers: { authorization: auth } }));
const expire = (url: string) => GeneratedFile.updateOne({ url }, { $set: { deleteAfter: new Date(Date.now() - 1000) } });
const order = (status: string, fileURLs: string[]) =>
  Order.collection.insertOne({ orderId: `o-${Math.random()}`, status, fileURLs, orderType: 'file', customerInfo: { name: 'A', phone: '1', email: 'a@x.com' } });

describe('recording generated files', () => {
  it('records a filled document for deletion a day later', async () => {
    const url = await uploadGeneratedFile(Buffer.from('x'), 'filled-documents/j1', 'application/pdf', { kind: 'filled', userId: 'u1' });
    const rec = await GeneratedFile.findOne({ url }).lean();
    expect(rec).toMatchObject({ storageId: url, provider: 'r2', folder: 'filled-documents/j1', kind: 'filled', userId: 'u1' });
    expect(Math.abs(rec!.deleteAfter.getTime() - (Date.now() + FILLED_TTL_MS))).toBeLessThan(5000);
  });
  it('deletes the render converter input as soon as the conversion ends, even when it fails', async () => {
    vi.stubEnv('DOCX_TO_PDF_PROVIDERS', 'render');
    vi.stubEnv('DOCX_TO_PDF_ALLOW_EXTERNAL', '1');
    await docxToPdf(Buffer.from('docx'));
    expect(store.files.size).toBe(0);
    expect(store.deleted[0][0]).toMatch(/conversion-input\//);
    expect(await GeneratedFile.countDocuments()).toBe(0);
    store.render.ok = false;
    await expect(docxToPdf(Buffer.from('docx'))).rejects.toThrow();
    expect(store.files.size).toBe(0);
    expect(await GeneratedFile.countDocuments()).toBe(0);
  });
  it('keeps a 1 hour record of the converter input when deleting it right away fails', async () => {
    vi.stubEnv('DOCX_TO_PDF_PROVIDERS', 'render');
    vi.stubEnv('DOCX_TO_PDF_ALLOW_EXTERNAL', '1');
    store.failDelete.add(`https://pub.r2.dev/conversion-input/document_${store.seq + 1}`);
    await docxToPdf(Buffer.from('docx'));
    const rec = await GeneratedFile.findOne({ kind: 'conversion_input' }).lean();
    expect(rec).toBeTruthy();
    expect(rec!.deleteAfter.getTime() - Date.now()).toBeLessThanOrEqual(60 * 60 * 1000);
    expect(rec!.deleteAfter.getTime() - Date.now()).toBeGreaterThan(59 * 60 * 1000);
  });
});

describe('GET /api/cron/cleanup-files', () => {
  it('needs the cron secret (Vercel Cron sends it as a bearer token)', async () => {
    expect((await cron('Bearer wrong')).status).toBe(401);
    expect((await cron('')).status).toBe(401);
    expect((await cron()).status).toBe(200);
  });
  it('deletes expired files, keeps fresh ones and those an open order still uses', async () => {
    const expired = await uploadGeneratedFile(Buffer.from('a'), 'filled-documents/a', 'application/pdf', { kind: 'filled' });
    const fresh = await uploadGeneratedFile(Buffer.from('b'), 'filled-documents/b', 'application/pdf', { kind: 'filled' });
    const inOpenOrder = await uploadGeneratedFile(Buffer.from('c'), 'filled-documents/c', 'application/pdf', { kind: 'filled' });
    const inFinishedOrder = await uploadGeneratedFile(Buffer.from('d'), 'filled-documents/d', 'application/pdf', { kind: 'filled' });
    for (const u of [expired, inOpenOrder, inFinishedOrder]) await expire(u);
    await order('printing', [inOpenOrder]);
    await order('completed', [inFinishedOrder]);
    const body = await (await cron()).json();
    expect(body).toMatchObject({ success: true, deleted: 2, postponed: 1, failed: 0 });
    expect(store.deleted).toEqual(expect.arrayContaining([[expired, 'r2'], [inFinishedOrder, 'r2']]));
    expect([...store.files].sort()).toEqual([fresh, inOpenOrder].sort());
    expect(await GeneratedFile.countDocuments({ url: { $in: [expired, inFinishedOrder] } })).toBe(0);
    const postponed = await GeneratedFile.findOne({ url: inOpenOrder }).lean();
    expect(postponed!.deleteAfter.getTime()).toBeGreaterThan(Date.now() + 23 * 60 * 60 * 1000);
  });
  it('keeps the record when the storage delete fails, so the next run retries', async () => {
    const url = await uploadGeneratedFile(Buffer.from('a'), 'filled-documents/a', 'application/pdf', { kind: 'filled' });
    await expire(url);
    store.failDelete.add(url);
    expect(await (await cron()).json()).toMatchObject({ deleted: 0, failed: 1 });
    expect(await GeneratedFile.countDocuments({ url })).toBe(1);
    store.failDelete.clear();
    expect(await (await cron()).json()).toMatchObject({ deleted: 1, failed: 0 });
  });
});
