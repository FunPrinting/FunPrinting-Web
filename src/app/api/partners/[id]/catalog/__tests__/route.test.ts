import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ findOne: vi.fn(), select: vi.fn(), lean: vi.fn() }));
vi.mock('@/lib/mongodb', () => ({ default: vi.fn(async () => undefined) }));
vi.mock('@/models/Partner', () => ({ default: { findOne: mocks.findOne } }));

import { GET } from '@/app/api/partners/[id]/catalog/route';

const ID = '64b7f0c2a1e4d5f6a7b8c9d0';
const call = (id: string) => GET(new NextRequest(`http://localhost/api/partners/${id}/catalog`), { params: Promise.resolve({ id }) });

describe('GET /api/partners/[id]/catalog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findOne.mockReturnValue({ select: mocks.select });
    mocks.select.mockReturnValue({ lean: mocks.lean });
  });
  it('returns the enabled products with from-prices and no private fields', async () => {
    mocks.lean.mockResolvedValue({
      _id: ID,
      businessName: 'North Gate Prints',
      servicesOffered: { printing: { enabled: true, maxPaperSize: 'a4', supportsColor: true, supportsBlackAndWhite: true }, photo: { passport: true } },
      pricing: { printing: { a4: { blackAndWhite: { singleSided: 3, doubleSided: 4 }, color: { singleSided: 6, doubleSided: 9 } } } },
    });
    const res = await call(ID);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(mocks.findOne).toHaveBeenCalledWith({ _id: ID, isActive: true });
    expect(mocks.select).toHaveBeenCalledWith('businessName servicesOffered pricing supportedPrinters');
    expect(Object.keys(body).sort()).toEqual(['products', 'shop', 'success']);
    expect(body.shop).toEqual({ id: ID, businessName: 'North Gate Prints' });
    expect(body.products.map((p: { id: string; fromPrice: number }) => [p.id, p.fromPrice])).toEqual([
      ['print_a4', 3],
      ['print_legal', 3],
      ['passport_photo', 50],
    ]);
    expect(JSON.stringify(body)).not.toMatch(/pricing|servicesOffered|razorpay/);
  });
  it('400 for a bad id, 404 for an unknown or unapproved shop', async () => {
    expect((await call('nope')).status).toBe(400);
    mocks.lean.mockResolvedValue(null);
    expect((await call(ID)).status).toBe(404);
  });
});
