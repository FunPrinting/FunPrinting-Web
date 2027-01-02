import type { Page, Request, Route } from '@playwright/test';
import { deflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';

export interface TestUser {
  name: string;
  email: string;
  role?: 'customer' | 'admin';
}

export const CUSTOMER: TestUser = { name: 'Riya Sharma', email: 'riya@example.com', role: 'customer' };
export const ADMIN: TestUser = { name: 'Admin', email: 'admin@example.com', role: 'admin' };

export const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

const ADMIN_INFO = {
  name: 'Fun Printing Store',
  email: 'support@funprinting.store',
  phone: '1234567890',
  address: 'Test Road',
  city: 'Test City',
  state: 'TS',
  pincode: '000000',
  country: 'India',
  website: '',
  description: 'Test store',
  isActive: true,
};

/**
 * Stubs the NextAuth session as `user` (or signed out), the admin check and the
 * admin-info endpoint that the root layout calls on every server render.
 * Without the admin-info stub every test triggers a MongoDB query and the layout
 * silently swallows the error, but the extra time makes navigation assertions flaky.
 */
export async function signIn(page: Page, user: TestUser | null) {
  await page.route('**/api/auth/session', (r) => r.fulfill(json(user ? { user, expires: '2099-01-01T00:00:00.000Z' } : {})));
  await page.route('**/api/auth/check-admin', (r) => r.fulfill(json({ isAdmin: user?.role === 'admin' })));
  await page.route('**/api/admin/info', (r) => r.fulfill(json({ success: true, admin: ADMIN_INFO })));
}

/**
 * Stubs one API route. `handler` gets the request and returns the JSON body
 * (or a [status, body] pair). Calls are recorded so tests can check what was sent.
 */
type Handler = ((req: Request) => unknown) | Record<string, unknown> | unknown[];

export async function api(page: Page, pattern: string | RegExp, handler: Handler) {
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  await page.route(pattern, async (route: Route) => {
    const req = route.request();
    let body: unknown = req.postData();
    try {
      body = req.postDataJSON();
    } catch {
      /* not JSON */
    }
    calls.push({ method: req.method(), url: req.url(), body });
    const out = typeof handler === 'function' ? await (handler as (r: Request) => unknown)(req) : handler;
    const [status, payload] = Array.isArray(out) && typeof out[0] === 'number' ? (out as [number, unknown]) : [200, out];
    await route.fulfill(json(payload, status));
  });
  return calls;
}

/** A real PDF with `pages` pages, for the upload input. */
export async function pdfFile(name: string, pages: number) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([595, 842]).drawText(`Page ${i + 1}`, { x: 50, y: 780 });
  return { name, mimeType: 'application/pdf', buffer: Buffer.from(await doc.save()) };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** A solid-colour PNG of width × height pixels, built without a canvas (for image uploads). */
export function pngFile(name: string, width: number, height: number, rgb: [number, number, number] = [70, 120, 200]) {
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  const buffer = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
  return { name, mimeType: 'image/png', buffer };
}
/** Razorpay's hosted page, replaced by a stub so tests can see the redirect. */
export const PAYMENT_URL = 'https://rzp.io/i/e2e-test';
export async function stubPaymentPage(page: Page) {
  await page.route('https://rzp.io/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Razorpay test page</h1>' }));
}

export const SHOP = {
  _id: '64b000000000000000000a01',
  businessName: 'Copy Corner',
  address: { street: 'Station Road', city: 'Haldwani', state: 'Uttarakhand', zipCode: '263139' },
  location: { type: 'Point', coordinates: [79.5, 29.2] },
  distance: 1.4,
  pricing: { perPageBW: 2, perPageColor: 10, binding: 30 },
  servicesOffered: { printing: true, binding: true, cashOnDelivery: false },
  deliveryPoints: [],
  delivery: { self: { radiusKm: 5, fee: 20, etaMinutes: 60 } },
};

export const TEMPLATE = {
  id: 'tpl-cover',
  name: 'Lab cover page',
  description: 'Cover page for lab files',
  category: 'lab-manual',
  placeholders: ['Full Name', 'Roll Number'],
  formSchema: [
    { key: 'Full Name', label: 'Full Name', type: 'text', required: true },
    { key: 'Roll Number', label: 'Roll Number', type: 'text', required: true },
  ],
  isPublic: true,
  isPaid: false,
  price: 0,
  allowFreeDownload: true,
  createdByName: 'Owner',
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
};

/** One open pickup slot tomorrow, for SchedulePicker (/api/partners/<id>/slots). */
export const SLOTS = {
  success: true,
  days: [
    {
      date: '2030-01-07',
      weekdayShort: 'Mon',
      dayNumber: '7',
      monthShort: 'Jan',
      isToday: false,
      isTomorrow: true,
      slots: [{ id: 'store-morning', label: '10:00 AM – 12:00 PM', startTime: '10:00', endTime: '12:00', target: 'store', maxOrders: null, bookedCount: 0, remaining: null, isFull: false }],
    },
  ],
};

/** The products of SHOP (/api/partners/<id>/catalog, /api/shops/<code>). */
const copiesOption = [{ key: 'copies', label: 'Copies', type: 'number', min: 1, max: 100, default: 1 }];
export const SHOP_PRODUCTS = [
  { id: 'print_a4', label: 'A4 printing', description: 'Documents on A4 paper', unit: 'page', category: 'document', icon: 'FileText', fromPrice: 2, options: copiesOption },
  { id: 'print_a3', label: 'A3 printing', description: 'Posters on A3 paper', unit: 'page', category: 'document', icon: 'Printer', fromPrice: 4, options: copiesOption },
  { id: 'binding_spiral', label: 'Spiral binding', description: 'Plastic spiral', unit: 'book', category: 'finishing', icon: 'BookOpen', fromPrice: 30, options: [] },
];

/**
 * The APIs /order calls besides the session: profile, shop list, shop catalogue, slots,
 * delivery options, COD eligibility and the upload.
 */
/**
 * GET /api/checkout/quote with the server's rules (src/lib/payments/discount.ts): 3% fee;
 * first-order discount 10% of the printing, capped at ₹30. `eligible` is what the server
 * would say for the caller ('if_new' when signed out).
 */
export async function stubCheckoutQuote(page: Page, eligible: boolean | 'if_new' = 'if_new') {
  return api(page, '**/api/checkout/quote?**', (req) => {
    const q = new URL(req.url()).searchParams;
    const printing = Number(q.get('printing') || 0);
    const delivery = Number(q.get('delivery') || 0);
    const subtotal = printing + delivery;
    const raw = Math.round(printing * 0.1);
    const discountPaise = eligible === false || q.get('paymentMethod') === 'cod' ? 0 : Math.min(raw, 3000);
    const fee = (n: number) => Math.round(n * 0.03);
    const s = subtotal - discountPaise;
    return {
      success: true,
      guest: { subtotal, fee: fee(subtotal), total: subtotal + fee(subtotal) },
      signedIn: { subtotal: s, fee: fee(s), total: s + fee(s), discountPaise, percent: 10, capped: raw > 3000, eligible: q.get('paymentMethod') === 'cod' ? false : eligible },
      signedInUser: eligible !== 'if_new',
    };
  });
}
export async function stubOrderPage(page: Page, { phone = '9876543210', partners = [SHOP] as unknown[], cod = false, quote = 'if_new' }: { phone?: string; partners?: unknown[]; cod?: boolean; quote?: boolean | 'if_new' } = {}) {
  await stubCheckoutQuote(page, quote);
  await api(page, '**/api/guest/session', { success: true });
  await api(page, '**/api/user/profile', { success: true, profile: { name: CUSTOMER.name, email: CUSTOMER.email, phone } });
  await api(page, '**/api/partners/nearby?**', { success: true, partners, pagination: { totalPages: 1 } });
  await api(page, '**/api/partners/*/catalog', { success: true, products: SHOP_PRODUCTS });
  await api(page, '**/api/partners/*/slots?**', SLOTS);
  await api(page, '**/api/delivery/options?**', { success: true, shop: { fee: 20, etaMinutes: 60, distanceKm: 2.1 }, courier: [] });
  await api(page, '**/api/cod/eligibility?**', cod ? { success: true, eligible: true, cashFee: 0 } : { success: true, eligible: false, reason: 'This shop does not take cash yet.', cashFee: 0 });
  await api(page, '**/api/upload-presign', { supported: false });
  const uploads = await api(page, '**/api/upload-file', { success: true, receipt: 'signed-receipt-1', pageCount: 3 });
  return { uploads };
}

/** The visible one of several buttons with this name (the step's own on desktop, the bottom bar's on phones). */
export const visibleButton = (page: Page, name: string | RegExp) => page.getByRole('button', { name }).locator('visible=true').first();

/** A step section of /order by its id (shop, files, options, pickup). */
export const step = (page: Page, id: 'shop' | 'files' | 'options' | 'pickup') => page.locator(`section[data-step="${id}"]`);
