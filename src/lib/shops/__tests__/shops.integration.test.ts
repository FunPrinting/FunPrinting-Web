import mongoose from 'mongoose';
import zlib from 'zlib';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NextRequest, NextResponse } from 'next/server';
import QRCode from 'qrcode';
import { PDFArray, PDFDocument, PDFRawStream } from 'pdf-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// --- mocks ---------------------------------------------------------------------
const auth = vi.hoisted(() => ({ partnerId: '', deviceId: undefined as string | undefined, none: false }));
vi.mock('@/lib/authz', () => ({
  resolvePartnerRequest: vi.fn(async () => {
    if (auth.none) return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
    const { default: Partner } = await import('@/models/Partner');
    return { partner: await Partner.findById(auth.partnerId), userId: 'u', deviceId: auth.deviceId };
  }),
}));
vi.mock('@/lib/wssClient', () => ({ notifyPartnerJobs: vi.fn(async () => ({ ok: true, delivered: 1 })) }));
// Lets a test force code collisions; real codes otherwise
const codes = vi.hoisted(() => ({ queue: [] as string[] }));
vi.mock('@/lib/shops/code', async (orig) => {
  const actual = await orig<typeof import('@/lib/shops/code')>();
  return { ...actual, generateShopCode: () => codes.queue.shift() ?? actual.generateShopCode() };
});

import Partner from '@/models/Partner';
import PartnerDevice from '@/models/PartnerDevice';
import PrintJob from '@/models/PrintJob';
import Order from '@/models/Order';
import Shop, { createShopWithCode } from '@/models/Shop';
import { migratePartnerShops } from '@/lib/shops/migration';
import { getShopsForPartner } from '@/lib/shops/service';
import { shopUrl } from '@/lib/shops/links';
import { POSTER_QR_OPTIONS } from '@/lib/shops/poster';
import { SHOP_CODE_PATTERN } from '@/lib/shops/code';
import { GET as listShops, POST as createShop } from '@/app/api/partner/shops/route';
import { PATCH as patchShop, DELETE as deleteShop } from '@/app/api/partner/shops/[id]/route';
import { GET as poster } from '@/app/api/partner/shops/[id]/poster/route';
import { GET as getSelf, PATCH as patchSelf } from '@/app/api/partner/devices/self/route';
import { GET as publicShop } from '@/app/api/shops/[code]/route';
import { GET as nearby } from '@/app/api/partners/nearby/route';

let mongo: MongoMemoryServer;
let partnerId = '';
let otherId = '';

const req = (path: string, method = 'GET', body?: unknown) =>
  new NextRequest(`http://localhost${path}`, { method, ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });
const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });

async function makePartner(userId: string, over: Record<string, unknown> = {}) {
  const p = await Partner.create({
    userId,
    businessName: `${userId} Prints`,
    isActive: true,
    location: { type: 'Point', coordinates: [77.2, 28.6] },
    address: { street: '1 Main Rd', city: 'Delhi', state: 'DL', zipCode: '110001' },
    phoneNumbers: ['9876543210'],
    servicesOffered: {
      printing: { enabled: true, maxPaperSize: 'a4', supportsColor: true, supportsBlackAndWhite: true, supportsDoubleSided: false },
      binding: { enabled: true, types: { spiral: true, perfect: false, staple: false } },
    },
    ...over,
  });
  return String(p._id);
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('shops');
  process.env.LOG_LEVEL = 'silent';
  const { default: connectDB } = await import('@/lib/mongodb');
  await connectDB();
  await Promise.all([Shop.init(), Order.init(), PrintJob.init(), PartnerDevice.init()]);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  codes.queue.length = 0;
  auth.none = false;
  auth.deviceId = undefined;
  partnerId = await makePartner('owner');
  otherId = await makePartner('other');
  auth.partnerId = partnerId;
});

// --- model ---------------------------------------------------------------------

describe('Shop model', () => {
  it('gives every shop a unique code from the alphabet', async () => {
    const shops = await Promise.all(Array.from({ length: 40 }, (_, i) => createShopWithCode({ partnerId, name: `S${i}` })));
    expect(new Set(shops.map((s) => s.code)).size).toBe(40);
    for (const s of shops) expect(s.code).toMatch(SHOP_CODE_PATTERN);
  });
  it('retries with a new code when the code is taken', async () => {
    codes.queue.push('AAAAAA');
    await createShopWithCode({ partnerId, name: 'first' });
    codes.queue.push('AAAAAA', 'AAAAAA', 'BBBBBB');
    const second = await createShopWithCode({ partnerId, name: 'second' });
    expect(second.code).toBe('BBBBBB');
    await expect(Shop.create({ partnerId, name: 'dup', code: 'AAAAAA' })).rejects.toMatchObject({ code: 11000 });
  });
});

// --- migration and lazy fallback ---------------------------------------------

describe('migratePartnerShops', () => {
  async function seedOldData(pid: string) {
    await PartnerDevice.create({ deviceId: `dev-${pid}`, partnerId: pid, userId: 'u', name: 'PC', refreshTokenHash: `h${pid}`, refreshExpiresAt: new Date(Date.now() + 1e9), lastSeenAt: new Date() });
    await PrintJob.create({ jobId: `JORD${pid}`, orderId: `ORD${pid}`, deliveryType: 'pickup', partnerId: pid, status: 'queued', files: [] });
    await PrintJob.create({ jobId: `JOLD${pid}`, orderId: `OLD${pid}`, deliveryType: 'pickup', partnerId: pid, status: 'printed', files: [] });
    // Raw inserts, like orders already in the database
    await Order.collection.insertOne({ orderId: `ORD${pid}`, amount: 10, status: 'paid', deliveryOption: { type: 'pickup', partnerId: pid } });
    await Order.collection.insertOne({ orderId: `OLD${pid}`, amount: 10, partnerId: pid, status: 'completed', deliveryOption: { type: 'pickup', partnerId: pid } });
  }

  it('dry run (the default) reports and writes nothing', async () => {
    await seedOldData(partnerId);
    const lines: string[] = [];
    const report = await migratePartnerShops({ log: (l) => lines.push(l) });
    expect(report).toMatchObject({ apply: false, partners: 2, shopsCreated: 2, devicesUpdated: 1, jobsUpdated: 1, ordersUpdated: 1 });
    expect(lines.join('\n')).toMatch(/\[dry run\]/);
    expect(await Shop.countDocuments()).toBe(0);
    expect(await PartnerDevice.countDocuments({ shopId: { $exists: true } })).toBe(0);
    expect(await PrintJob.countDocuments({ shopId: { $exists: true } })).toBe(0);
    expect(await Order.countDocuments({ shopId: { $exists: true } })).toBe(0);
  });

  it('--apply creates shop 1 from the profile and points devices, active jobs and open orders at it; idempotent', async () => {
    await seedOldData(partnerId);
    const report = await migratePartnerShops({ apply: true });
    expect(report).toMatchObject({ apply: true, partners: 2, shopsCreated: 2, partnersWithShops: 0, devicesUpdated: 1, jobsUpdated: 1, ordersUpdated: 1 });
    const [shop] = await Shop.find({ partnerId }).lean();
    expect(shop).toMatchObject({ name: 'owner Prints', location: { type: 'Point', coordinates: [77.2, 28.6] }, address: { city: 'Delhi', zipCode: '110001' }, phone: '9876543210', isActive: true });
    expect(shop.services).toBeUndefined(); // follows the partner's services
    const id = String(shop._id);
    expect((await PartnerDevice.findOne({ partnerId }).lean())!.shopId).toBe(id);
    expect((await PrintJob.findOne({ jobId: `JORD${partnerId}` }).lean())!.shopId).toBe(id);
    expect((await PrintJob.findOne({ jobId: `JOLD${partnerId}` }).lean())!.shopId).toBeUndefined();
    expect((await Order.findOne({ orderId: `ORD${partnerId}` }).lean<any>()).shopId).toBe(id);
    expect((await Order.findOne({ orderId: `OLD${partnerId}` }).lean<any>()).shopId).toBeUndefined();

    const again = await migratePartnerShops({ apply: true });
    expect(again).toMatchObject({ shopsCreated: 0, partnersWithShops: 2, devicesUpdated: 0, jobsUpdated: 0, ordersUpdated: 0 });
    expect(await Shop.countDocuments()).toBe(2);
  });

  it('leaves devices of partners with several shops for the owner to assign', async () => {
    await createShopWithCode({ partnerId, name: 'A' });
    await createShopWithCode({ partnerId, name: 'B' });
    await seedOldData(partnerId);
    const report = await migratePartnerShops({ apply: true });
    expect(report.multiShopPartners).toEqual([partnerId]);
    expect(await PartnerDevice.countDocuments({ shopId: { $exists: true } })).toBe(0);
  });
});

describe('getShopsForPartner (works before the migration)', () => {
  it('creates shop 1 once, even when called concurrently', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => getShopsForPartner(partnerId)));
    for (const r of results) expect(r).toHaveLength(1);
    expect(await Shop.countDocuments({ partnerId })).toBe(1);
    expect((await getShopsForPartner(partnerId))[0].name).toBe('owner Prints');
  });
  it('does not create a shop for a partner whose shops are all deactivated', async () => {
    await createShopWithCode({ partnerId, name: 'Closed', isActive: false });
    expect(await getShopsForPartner(partnerId)).toEqual([]);
    expect(await Shop.countDocuments({ partnerId })).toBe(1);
  });
});

// --- partner shop API ----------------------------------------------------------

describe('partner shop API', () => {
  it('GET lists the caller’s shops (creating shop 1) in the documented shape', async () => {
    const res = await listShops(req('/api/partner/shops'));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.shops).toHaveLength(1);
    const s = json.shops[0];
    expect(Object.keys(s).sort()).toEqual(['_id', 'address', 'code', 'effectiveServices', 'isActive', 'location', 'name', 'openHours', 'phone', 'qrUrl', 'services'].sort());
    expect(s.qrUrl).toBe(shopUrl(s.code));
    expect(s.effectiveServices.binding.types.spiral).toBe(true);
  });

  it('POST creates a shop; refuses services the partner does not offer (400) and bad input', async () => {
    const ok = await createShop(req('/api/partner/shops', 'POST', { name: 'North Gate', location: { type: 'Point', coordinates: [77.3, 28.7] }, openHours: 'Mon–Sat 9–8', services: { binding: { enabled: false } } }));
    expect(ok.status).toBe(201);
    const { shop } = await ok.json();
    expect(shop).toMatchObject({ name: 'North Gate', openHours: 'Mon–Sat 9–8', services: { binding: { enabled: false } }, effectiveServices: { binding: { enabled: false } } });
    expect(await Shop.countDocuments({ partnerId })).toBe(2); // shop 1 + this one

    const extra = await createShop(req('/api/partner/shops', 'POST', { name: 'X', services: { printing: { supportsDoubleSided: true } } }));
    expect(extra.status).toBe(400);
    expect((await extra.json()).error).toMatch(/printing\.supportsDoubleSided/);
    const a3 = await createShop(req('/api/partner/shops', 'POST', { name: 'X', services: { printing: { maxPaperSize: 'a3' } } }));
    expect(a3.status).toBe(400);
    expect((await createShop(req('/api/partner/shops', 'POST', { name: '' }))).status).toBe(400);
    expect((await createShop(req('/api/partner/shops', 'POST', { name: 'X', services: { teleport: { enabled: true } } }))).status).toBe(400);
    expect((await createShop(req('/api/partner/shops', 'POST', { name: 'X', partnerId: otherId }))).status).toBe(400);
  });

  it('another partner’s shop is 404 for PATCH, DELETE and the poster', async () => {
    const theirs = await createShopWithCode({ partnerId: otherId, name: 'Theirs' });
    const id = String(theirs._id);
    expect((await patchShop(req(`/api/partner/shops/${id}`, 'PATCH', { name: 'Mine now' }), ctx({ id }))).status).toBe(404);
    expect((await deleteShop(req(`/api/partner/shops/${id}`, 'DELETE'), ctx({ id }))).status).toBe(404);
    expect((await poster(req(`/api/partner/shops/${id}/poster`), ctx({ id }))).status).toBe(404);
    expect((await patchShop(req('/api/partner/shops/nope', 'PATCH', { name: 'x' }), ctx({ id: 'nope' }))).status).toBe(404);
    expect((await Shop.findById(id).lean())!.name).toBe('Theirs');
  });

  it('PATCH edits fields, clears them with null, and validates services', async () => {
    const shop = await createShopWithCode({ partnerId, name: 'Old', phone: '123456', location: { type: 'Point', coordinates: [1, 2] } });
    const id = String(shop._id);
    const res = await patchShop(req(`/api/partner/shops/${id}`, 'PATCH', { name: 'New', phone: null, location: null, address: { city: 'Pune' }, services: { printing: { supportsColor: false } } }), ctx({ id }));
    expect(res.status).toBe(200);
    const { shop: s } = await res.json();
    expect(s).toMatchObject({ name: 'New', phone: null, location: null, address: { city: 'Pune' }, effectiveServices: { printing: { supportsColor: false, supportsBlackAndWhite: true } } });
    expect((await patchShop(req(`/api/partner/shops/${id}`, 'PATCH', { services: { photo: { passport: true } } }), ctx({ id }))).status).toBe(400);
  });

  it('DELETE deactivates, but refuses the last active shop (409)', async () => {
    const [first] = await getShopsForPartner(partnerId);
    const firstId = String(first._id);
    const last = await deleteShop(req(`/api/partner/shops/${firstId}`, 'DELETE'), ctx({ id: firstId }));
    expect(last.status).toBe(409);
    expect((await last.json()).error).toMatch(/only active shop/);
    expect((await patchShop(req(`/api/partner/shops/${firstId}`, 'PATCH', { isActive: false }), ctx({ id: firstId }))).status).toBe(409);

    const second = await createShopWithCode({ partnerId, name: 'Second' });
    const ok = await deleteShop(req(`/api/partner/shops/${firstId}`, 'DELETE'), ctx({ id: firstId }));
    expect(ok.status).toBe(200);
    expect((await ok.json()).shop.isActive).toBe(false);
    const secondId = String(second._id);
    expect((await deleteShop(req(`/api/partner/shops/${secondId}`, 'DELETE'), ctx({ id: secondId }))).status).toBe(409);
  });

  it('needs a partner sign-in', async () => {
    auth.none = true;
    expect((await listShops(req('/api/partner/shops'))).status).toBe(401);
  });
});

// --- device shop ---------------------------------------------------------------

describe('PATCH /api/partner/devices/self', () => {
  beforeEach(async () => {
    await PartnerDevice.create({ deviceId: 'my-device-1', partnerId, userId: 'u', name: 'Counter PC', refreshTokenHash: 'h1', refreshExpiresAt: new Date(Date.now() + 1e9), lastSeenAt: new Date() });
  });
  it('sets and clears the calling device’s shop', async () => {
    auth.deviceId = 'my-device-1';
    const shop = await createShopWithCode({ partnerId, name: 'Front' });
    const id = String(shop._id);
    const res = await patchSelf(req('/api/partner/devices/self', 'PATCH', { shopId: id }));
    expect(res.status).toBe(200);
    expect((await res.json()).device).toMatchObject({ deviceId: 'my-device-1', shopId: id, shopName: 'Front' });
    expect((await (await getSelf(req('/api/partner/devices/self'))).json()).device).toMatchObject({ shopId: id, shopName: 'Front' });
    const cleared = await patchSelf(req('/api/partner/devices/self', 'PATCH', { shopId: null }));
    expect((await cleared.json()).device).toMatchObject({ shopId: null, shopName: null });
  });
  it('refuses another partner’s shop, deactivated shops, bad bodies and web sessions', async () => {
    auth.deviceId = 'my-device-1';
    const theirs = await createShopWithCode({ partnerId: otherId, name: 'Theirs' });
    expect((await patchSelf(req('/api/partner/devices/self', 'PATCH', { shopId: String(theirs._id) }))).status).toBe(404);
    const closed = await createShopWithCode({ partnerId, name: 'Closed', isActive: false });
    expect((await patchSelf(req('/api/partner/devices/self', 'PATCH', { shopId: String(closed._id) }))).status).toBe(404);
    expect((await patchSelf(req('/api/partner/devices/self', 'PATCH', { shopId: 5 }))).status).toBe(400);
    expect((await PartnerDevice.findOne({ deviceId: 'my-device-1' }).lean())!.shopId).toBeUndefined();
    auth.deviceId = undefined;
    expect((await patchSelf(req('/api/partner/devices/self', 'PATCH', { shopId: null }))).status).toBe(403);
  });
});

// --- poster --------------------------------------------------------------------

/** The black squares of the QR code drawn in the poster, as a module grid. */
async function qrFromPdf(bytes: Uint8Array): Promise<boolean[][]> {
  const doc = await PDFDocument.load(bytes);
  const contents = doc.getPage(0).node.Contents()!;
  const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
  let ops = '';
  for (const ref of refs) {
    const stream = doc.context.lookup(ref) as PDFRawStream;
    const raw = Buffer.from(stream.getContents());
    ops += stream.dict.toString().includes('FlateDecode') ? zlib.inflateSync(raw).toString('latin1') : raw.toString('latin1');
  }
  const squares: Array<{ x: number; y: number; m: number }> = [];
  // pdf-lib draws a filled rectangle as: q, fill colour, ..., translate (cm), path, f, Q
  const re = /q\n0 0 0 rg\n[\s\S]*?1 0 0 1 ([\d.-]+) ([\d.-]+) cm\n[\s\S]*?0 0 m\n0 ([\d.]+) l\n[\s\S]*?f\nQ/g;
  for (const m of ops.matchAll(re)) squares.push({ x: Number(m[1]), y: Number(m[2]), m: Number(m[3]) });
  const size = squares[0].m;
  const minX = Math.min(...squares.map((s) => s.x));
  const maxY = Math.max(...squares.map((s) => s.y));
  const cells = squares.map((s) => ({ c: Math.round((s.x - minX) / size), r: Math.round((maxY - s.y) / size) }));
  const n = Math.max(...cells.map((c) => c.c), ...cells.map((c) => c.r)) + 1;
  const grid = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  for (const { r, c } of cells) grid[r][c] = true;
  return grid;
}

describe('GET /api/partner/shops/[id]/poster', () => {
  it('returns a PDF whose QR code encodes the shop URL', async () => {
    const shop = await createShopWithCode({ partnerId, name: 'Poster Shop' });
    const id = String(shop._id);
    for (const size of ['a4', 'a5']) {
      const res = await poster(req(`/api/partner/shops/${id}/poster?size=${size}`), ctx({ id }));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/pdf');
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe('%PDF-');
      const expected = QRCode.create(shopUrl(shop.code), POSTER_QR_OPTIONS).modules;
      const grid = await qrFromPdf(bytes);
      expect(grid.length).toBe(expected.size);
      for (let r = 0; r < expected.size; r++) for (let c = 0; c < expected.size; c++) expect(grid[r][c]).toBe(Boolean(expected.get(r, c)));
      const page = (await PDFDocument.load(bytes)).getPage(0);
      expect(Math.round(page.getWidth())).toBe(size === 'a4' ? 595 : 420);
    }
  });
  it('copes with shop names the PDF fonts cannot draw', async () => {
    const shop = await createShopWithCode({ partnerId, name: 'प्रिंट शॉप ₹ Prints' });
    const id = String(shop._id);
    const res = await poster(req(`/api/partner/shops/${id}/poster`), ctx({ id }));
    expect(res.status).toBe(200);
  });
});

// --- public --------------------------------------------------------------------

describe('GET /api/shops/[code]', () => {
  it('returns the public shop and its products, cached for 60 s', async () => {
    const shop = await createShopWithCode({ partnerId, name: 'Public', openHours: '9–8', phone: '999999', address: { city: 'Delhi' }, location: { type: 'Point', coordinates: [77, 28] }, services: { binding: { enabled: false } } });
    const res = await publicShop(req(`/api/shops/${shop.code.toLowerCase()}`), ctx({ code: shop.code.toLowerCase() }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toMatch(/s-maxage=60/);
    const json = await res.json();
    expect(Object.keys(json.shop).sort()).toEqual(['address', 'businessName', 'code', 'id', 'location', 'name', 'openHours', 'partnerId'].sort());
    expect(json.shop).toMatchObject({ id: String(shop._id), code: shop.code, name: 'Public', openHours: '9–8', partnerId, businessName: 'owner Prints', location: { coordinates: [77, 28] } });
    const ids = json.products.map((p: { id: string }) => p.id);
    expect(ids).toContain('print_a4');
    expect(ids).not.toContain('binding_spiral'); // switched off at this shop
    expect(JSON.stringify(json)).not.toMatch(/999999|razorpay|services/);
  });
  it('404s for unknown codes, deactivated shops and inactive partners', async () => {
    const shop = await createShopWithCode({ partnerId, name: 'Closed', isActive: false });
    for (const code of ['ZZZZZZ', 'bad', shop.code]) {
      const res = await publicShop(req(`/api/shops/${code}`), ctx({ code }));
      expect(res.status).toBe(404);
      expect((await res.json()).success).toBe(false);
    }
    const open = await createShopWithCode({ partnerId: otherId, name: 'Paused partner' });
    await Partner.updateOne({ _id: otherId }, { isActive: false });
    expect((await publicShop(req(`/api/shops/${open.code}`), ctx({ code: open.code }))).status).toBe(404);
  });
});

describe('GET /api/partners/nearby', () => {
  it('keeps the partner fields and adds shops (with effective services) and delivery points', async () => {
    await Partner.updateOne({ _id: partnerId }, { $set: { deliveryPoints: [{ name: 'Hostel gate', location: { type: 'Point', coordinates: [77.21, 28.61] }, isActive: true }] } });
    await createShopWithCode({ partnerId, name: 'Colour shop', location: { type: 'Point', coordinates: [77.2, 28.6] } });
    await createShopWithCode({ partnerId, name: 'B&W shop', location: { type: 'Point', coordinates: [77.3, 28.7] }, services: { printing: { supportsColor: false } } });
    const res = await nearby(new Request('http://localhost/api/partners/nearby?lat=28.6&lng=77.2&color=true'));
    const json = await res.json();
    const mine = json.partners.find((p: { _id: string }) => String(p._id) === partnerId);
    expect(mine).toMatchObject({ businessName: 'owner Prints', pricing: expect.any(Object), deliveryPoints: [expect.objectContaining({ name: 'Hostel gate' })] });
    expect(mine.shops.map((s: { name: string }) => s.name)).toEqual(['Colour shop']); // the B&W shop can't print colour
    expect(json.shops.find((s: { name: string }) => s.name === 'Colour shop')).toMatchObject({ partnerId, shopId: expect.any(String), code: expect.stringMatching(SHOP_CODE_PATTERN), distance: expect.any(Number), services: { printing: { supportsColor: true } }, pricingSummary: { bwPage: 2, colorPage: 5, binding: 30 } });
    expect(json.deliveryPoints).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Hostel gate', partnerId })]));
    // The other partner had no shop: shop 1 was made from its profile
    expect(json.shops.filter((s: { partnerId: string }) => s.partnerId === otherId)).toHaveLength(1);
  });
});
