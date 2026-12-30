import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ resolvePartnerRequest: vi.fn() }));
vi.mock('@/lib/authz', () => ({ resolvePartnerRequest: mocks.resolvePartnerRequest }));
vi.mock('@/lib/delivery/options', () => ({ ensureCourierPickup: vi.fn(async () => undefined) }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: vi.fn() }));

import Partner from '@/models/Partner';
import { POST } from '@/app/api/partner/profile/route';

/** A real (unsaved) Partner document; save() is stubbed, there is no database. */
function shop(over: Record<string, unknown> = {}) {
  const doc = new Partner({
    userId: 'u_partner',
    businessName: 'North Gate Prints',
    isActive: true,
    location: { type: 'Point', coordinates: [77, 28] },
    pricing: { photo: { passportSheet: 70 } },
    servicesOffered: { printing: { enabled: true, maxPaperSize: 'a4', supportsColor: true, supportsBlackAndWhite: true, supportsDoubleSided: false }, photo: { passport: true, idCard: false, miniPrints: false } },
    ...over,
  });
  const save = vi.fn(async () => doc);
  (doc as unknown as { save: typeof save }).save = save;
  return { doc, save };
}

const post = (body: unknown) =>
  POST(new NextRequest('http://localhost/api/partner/profile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }));

describe('POST /api/partner/profile: prices and services', () => {
  let current: ReturnType<typeof shop>;
  beforeEach(() => {
    vi.clearAllMocks();
    current = shop();
    mocks.resolvePartnerRequest.mockResolvedValue({ partner: current.doc, userId: 'u_partner' });
  });

  it.each([
    ['null price', { pricing: { printing: { a4: { blackAndWhite: { singleSided: null } } } } }, /pricing\.printing\.a4\.blackAndWhite\.singleSided/],
    ['negative price', { pricing: { lamination: { a4: -5 } } }, /pricing\.lamination\.a4: must be ₹0 or more/],
    ['negative binding number', { pricing: { binding: -1 } }, /pricing\.binding/],
    ['string price', { pricing: { plasticFiles: '10' } }, /pricing\.plasticFiles/],
    ['null photo price', { pricing: { photo: { passportSheet: null } } }, /pricing\.photo\.passportSheet/],
    ['unknown pricing key', { pricing: { printing: { a5: {} } } }, /unknown field "a5"/],
    ['unknown services key', { servicesOffered: { teleportation: { enabled: true } } }, /unknown field "teleportation"/],
    ['non-boolean flag', { servicesOffered: { photo: { passport: 'yes' } } }, /servicesOffered\.photo\.passport: must be true or false/],
    ['bad paper size', { servicesOffered: { printing: { maxPaperSize: 'a2' } } }, /servicesOffered\.printing\.maxPaperSize/],
  ])('rejects %s with 400 and saves nothing', async (_name, body, message) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toMatch(message);
    expect(current.save).not.toHaveBeenCalled();
  });

  it('rejects NaN and Infinity (as JSON cannot carry them) with 400, not 500', async () => {
    const nan = await post('{"pricing":{"scanning":NaN}}');
    expect(nan.status).toBe(400);
    expect(await nan.json()).toMatchObject({ error: 'Invalid JSON body' });
    const inf = await post('{"pricing":{"scanning":1e999}}');
    expect(inf.status).toBe(400);
    expect(current.save).not.toHaveBeenCalled();
  });

  it('applies a valid partial update and keeps prices and services that were not sent', async () => {
    const res = await post({
      pricing: {
        printing: { legal: { blackAndWhite: { singleSided: 3, doubleSided: 4.5 } } },
        binding: { perfect: 55 },
        photo: { idCardSheet: 12 },
      },
      servicesOffered: { binding: { enabled: true, types: { spiral: true } }, lamination: { enabled: true } },
    });
    expect(res.status).toBe(200);
    expect(current.save).toHaveBeenCalledOnce();
    const saved = current.doc.toObject() as any;
    expect(saved.pricing.printing.legal.blackAndWhite).toEqual({ singleSided: 3, doubleSided: 4.5 });
    expect(saved.pricing.printing.a4.blackAndWhite.singleSided).toBe(2); // untouched default
    expect(saved.pricing.binding).toEqual({ spiral: 30, perfect: 55, staple: 10 });
    expect(saved.pricing.photo).toEqual({ passportSheet: 70, idCardSheet: 12, miniPrintSheet: 15 });
    expect(saved.servicesOffered.binding).toEqual({ enabled: true, types: { spiral: true, perfect: false, staple: false } });
    expect(saved.servicesOffered.lamination).toEqual({ enabled: true, maxSize: 'a4' });
    expect(saved.servicesOffered.photo).toEqual({ passport: true, idCard: false, miniPrints: false });
    expect(saved.servicesOffered.printing.maxPaperSize).toBe('a4');
  });

  it('accepts the full payload the partner apps send', async () => {
    const prices = (s: number, d: number) => ({ singleSided: s, doubleSided: d });
    const res = await post({
      servicesOffered: {
        printing: { enabled: true, maxPaperSize: 'a3', supportsColor: true, supportsBlackAndWhite: true, supportsDoubleSided: true },
        binding: { enabled: true, types: { spiral: true, perfect: false, staple: true } },
        lamination: { enabled: false, maxSize: 'a4' },
        scanning: { enabled: false },
        photocopying: { enabled: false, supportsColor: false },
        plasticFiles: { enabled: true },
        delivery: { enabled: false },
        customServices: [],
      },
      pricing: {
        printing: {
          a4: { blackAndWhite: prices(2, 3), color: prices(5, 8) },
          a3: { blackAndWhite: prices(4, 6), color: prices(10, 15) },
          letter: { blackAndWhite: prices(2, 3), color: prices(5, 8) },
          legal: { blackAndWhite: prices(2, 3), color: prices(5, 8) },
        },
        binding: { spiral: 30, perfect: 50, staple: 10 },
        lamination: { a4: 20, a3: 40 },
        scanning: 5,
        photocopying: { blackAndWhite: 2, color: 10 },
        plasticFiles: 10,
        customServices: [],
      },
    });
    expect(res.status).toBe(200);
    const saved = current.doc.toObject() as any;
    expect(saved.servicesOffered.printing.maxPaperSize).toBe('a3');
    expect(saved.servicesOffered.photo.passport).toBe(true); // not sent by the apps: kept
    expect(saved.pricing.photo.passportSheet).toBe(70);
  });
});

describe('POST /api/partner/profile: payouts', () => {
  beforeEach(() => vi.clearAllMocks());
  const use = (over: Record<string, unknown>) => {
    const current = shop(over);
    mocks.resolvePartnerRequest.mockResolvedValue({ partner: current.doc, userId: 'u_partner' });
    return current;
  };

  it('going online needs a payout account: 409 payout_required', async () => {
    const { save } = use({ isOnline: false });
    const res = await post({ isOnline: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'payout_required' });
    expect(save).not.toHaveBeenCalled();
  });

  it.each([
    ['an active payout', { payout: { method: 'upi', display: 'ab••••@okaxis', beneficiaryName: 'A B', status: 'active', updatedAt: new Date() } }],
    ['a pending payout', { payout: { method: 'bank_account', display: 'HDFC0001234 •••• 6789', beneficiaryName: 'A B', status: 'pending', updatedAt: new Date() } }],
    ['Cash on Pickup on', { cod: { enabled: true, allowAtPickupPoints: false, maxOrderAmount: 200, cashFee: 0 } }],
    ['already online (left alone)', { isOnline: true }],
  ])('goes online with %s', async (_label, over) => {
    const { doc, save } = use({ isOnline: false, ...over });
    const res = await post({ isOnline: true });
    expect(res.status).toBe(200);
    expect(doc.isOnline).toBe(true);
    expect(save).toHaveBeenCalled();
  });

  it('ignores razorpayAccountId from the partner', async () => {
    const { doc } = use({ isActive: false });
    await post({ razorpayAccountId: 'acc_ABCDEFGHIJKLMN' });
    expect(doc.razorpayAccountId).toBeUndefined();
  });
});
