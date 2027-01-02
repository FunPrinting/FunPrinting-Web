import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ shop: null as null | { shop: { code: string } } }));
vi.mock('@/lib/shops/public', () => ({ getPublicShop: vi.fn(async () => mocks.shop) }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error('REDIRECT'), { url });
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
import ShopLink from '../page';

const open = (code: string, search: Record<string, string> = {}) =>
  ShopLink({ params: Promise.resolve({ code }), searchParams: Promise.resolve(search) }).catch((e: Error & { url?: string }) => e.url ?? e.message);

describe('/s/<code> (shop QR)', () => {
  beforeEach(() => {
    mocks.shop = { shop: { code: 'K7M2QP' } };
  });
  it('goes straight to step 2 of /order with the shop chosen', async () => {
    expect(await open('k7m2qp')).toBe('/order?shop=K7M2QP&step=2');
  });
  it('passes on a product', async () => {
    expect(await open('K7M2QP', { product: 'passport_photo' })).toBe('/order?shop=K7M2QP&step=2&product=passport_photo');
    expect(await open('K7M2QP', { product: '"><script>' })).toBe('/order?shop=K7M2QP&step=2');
  });
  it('unknown or closed shop: not found', async () => {
    mocks.shop = null;
    expect(await open('NOPE00')).toBe('NOT_FOUND');
  });
});
