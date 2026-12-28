import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const auth = vi.hoisted(() => ({ user: null as null | { id: string; email: string; role?: string } }));
const files = vi.hoisted(() => new Map<string, Buffer>());
const stored = vi.hoisted(() => [] as Array<{ buffer: Buffer; folder: string; mime?: string }>);

vi.mock('@/lib/authz', () => ({
  requireUser: vi.fn(async () => auth.user ?? NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 })),
}));
vi.mock('@/lib/ratelimit', () => ({ photoSheetRateLimit: {}, checkRateLimit: vi.fn(async () => null) }));
vi.mock('@/lib/storage', () => ({
  uploadFile: vi.fn(async (buffer: Buffer, folder: string, mime?: string) => {
    stored.push({ buffer, folder, mime });
    return `https://files.example.com/${folder}/sheet_${stored.length}.pdf`;
  }),
}));
vi.mock('@/lib/documents/fileUrls', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/documents/fileUrls')>();
  return {
    ...real,
    fetchTrustedFile: vi.fn(async (url: string) => {
      const buffer = files.get(url);
      if (!buffer) throw new real.FileFetchError('File not found', 404);
      return { buffer, contentType: null };
    }),
  };
});

import { signUploadReceipt, verifyUploadReceipt } from '@/lib/uploads/receipt';
import { checkRateLimit } from '@/lib/ratelimit';

const ME = 'me@example.com';
const photo = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: '#88aacc' } }).jpeg().toBuffer();

async function upload(name: string, buffer: Buffer, mime = 'image/jpeg', uid = ME) {
  const url = `https://files.example.com/print-service/${name}`;
  files.set(url, buffer);
  return signUploadReceipt({ url, printUrl: `${url}.pdf`, name, mime, size: buffer.length, pages: 1, estimated: false, uid });
}

async function call(body: unknown) {
  const { POST } = await import('@/app/api/photo-sheet/route');
  const res = await POST(new NextRequest('http://x/api/photo-sheet', { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, data: await res.json() };
}

beforeEach(() => {
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret-for-photo-sheets');
  auth.user = { id: 'u1', email: ME };
  files.clear();
  stored.length = 0;
});

describe('POST /api/photo-sheet', () => {
  it('needs sign-in', async () => {
    auth.user = null;
    expect((await call({})).status).toBe(401);
  });

  it('builds a passport sheet and returns a receipt checkout accepts', async () => {
    const receipt = await upload('me.jpg', await photo(1000, 1300));
    const { status, data } = await call({ product: 'passport_photo', perSheet: 8, images: [{ receipt, crop: { x: 10, y: 20, width: 700, height: 900, rotate: 0 } }] });
    expect(status).toBe(200);
    expect(data).toMatchObject({
      success: true,
      pages: 1,
      sheets: 1,
      perSheet: 8,
      size: 'passport_35x45',
      effectiveDpi: 300,
      warnings: [],
      options: { product: 'passport_photo', perSheet: 8, pageSize: 'A4', color: 'color', sided: 'single' },
    });
    expect(data.preview).toMatch(/^data:image\/jpeg;base64,/);
    expect(checkRateLimit).toHaveBeenCalledWith(expect.anything(), `photo-sheet:${ME}`);

    // The same verification checkout runs (src/lib/payments/checkout.ts)
    const check = verifyUploadReceipt(data.receipt, ME);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.receipt).toMatchObject({ mime: 'application/pdf', pages: 1, estimated: false, uid: ME, name: 'Passport photos (8 per sheet).pdf' });
    expect(check.receipt.printUrl).toBe(check.receipt.url);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ folder: 'photo-sheets', mime: 'application/pdf' });
    expect(check.receipt.size).toBe(stored[0].buffer.length);
    const pdf = await PDFDocument.load(stored[0].buffer);
    expect(pdf.getPageCount()).toBe(1);
    expect(pdf.getPage(0).getSize()).toEqual({ width: 595.28, height: 841.89 });
    // Another user cannot use the generated receipt
    expect(verifyUploadReceipt(data.receipt, 'other@example.com').ok).toBe(false);
  });

  it("rejects another user's receipt", async () => {
    const receipt = await upload('theirs.jpg', await photo(800, 1000), 'image/jpeg', 'other@example.com');
    const { status, data } = await call({ product: 'passport_photo', perSheet: 4, images: [{ receipt }] });
    expect(status).toBe(403);
    expect(data.error).toMatch(/another user/);
    expect(stored).toHaveLength(0);
  });

  it('rejects a forged receipt', async () => {
    const receipt = await upload('me.jpg', await photo(800, 1000));
    const [payload] = receipt.split('.');
    const { status } = await call({ product: 'passport_photo', perSheet: 4, images: [{ receipt: `${payload}.AAAA` }] });
    expect(status).toBe(400);
  });

  it('rejects non-images: by receipt type and by content', async () => {
    const pdfReceipt = await upload('notes.pdf', Buffer.from('%PDF-1.7'), 'application/pdf');
    const a = await call({ product: 'passport_photo', perSheet: 4, images: [{ receipt: pdfReceipt }] });
    expect(a.status).toBe(400);
    expect(a.data.error).toMatch(/not a photo/);
    const fake = await upload('fake.jpg', Buffer.from('this is not a jpeg'));
    const b = await call({ product: 'passport_photo', perSheet: 4, images: [{ receipt: fake }] });
    expect(b.status).toBe(400);
    expect(b.data.error).toMatch(/not an image/);
    const svg = await upload('x.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml');
    expect((await call({ product: 'passport_photo', perSheet: 4, images: [{ receipt: svg }] })).status).toBe(400);
    expect(stored).toHaveLength(0);
  });

  it('rejects crops outside the image', async () => {
    const receipt = await upload('me.jpg', await photo(800, 1000));
    const { status, data } = await call({ product: 'passport_photo', perSheet: 4, images: [{ receipt, crop: { x: 200, y: 0, width: 700, height: 900, rotate: 0 } }] });
    expect(status).toBe(400);
    expect(data.error).toMatch(/inside the 800 × 1000/);
    // Negative / fractional values are refused by the schema
    expect((await call({ product: 'passport_photo', perSheet: 4, images: [{ receipt, crop: { x: -1, y: 0, width: 70, height: 90, rotate: 0 } }] })).status).toBe(400);
    expect((await call({ product: 'passport_photo', perSheet: 4, images: [{ receipt, crop: { x: 0, y: 0, width: 70, height: 90, rotate: 45 } }] })).status).toBe(400);
    expect(stored).toHaveLength(0);
  });

  it('checks perSheet, size and the number of images per product', async () => {
    const r = await upload('me.jpg', await photo(1100, 700));
    expect((await call({ product: 'passport_photo', perSheet: 30, images: [{ receipt: r }] })).data.error).toMatch(/choose 4, 6, 8/);
    expect((await call({ product: 'id_card_copy', perSheet: 1, size: 'square_51', images: [{ receipt: r }] })).status).toBe(400);
    expect((await call({ product: 'passport_photo', perSheet: 4, images: [{ receipt: r }, { receipt: r }] })).status).toBe(400);
    expect((await call({ product: 'id_card_copy', perSheet: 1, images: [{ receipt: r }, { receipt: r }, { receipt: r }] })).status).toBe(400);
    expect((await call({ product: 'mini_prints', perSheet: 2, images: [{ receipt: r }, { receipt: r }, { receipt: r }] })).status).toBe(400);
  });

  it('ID card sheets go to their own folder; low-res photos are flagged', async () => {
    const front = await upload('front.jpg', await photo(500, 316));
    const back = await upload('back.jpg', await photo(500, 316));
    const { status, data } = await call({ product: 'id_card_copy', perSheet: 2, images: [{ receipt: front }, { receipt: back }] });
    expect(status).toBe(200);
    expect(stored[0].folder).toBe('id-card-sheets');
    // 500 px over 85.6 mm ≈ 148 DPI
    expect(data.effectiveDpi).toBeLessThan(250);
    expect(data.warnings).toEqual(['low_resolution']);
    expect(data.size).toBeUndefined();
  });
});
