import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const state = vi.hoisted(() => ({
  limited: false,
  keys: [] as string[],
  limiters: [] as unknown[],
  partner: null as null | { userId: string; partnerId: string },
  customerTyp: false,
}));

vi.mock('@/lib/ratelimit', () => ({
  geocodeRateLimit: { name: 'geocode' },
  reverseGeocodeRateLimit: { name: 'reverse' },
  getClientIdentifier: (req: NextRequest) => req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'anonymous',
  checkRateLimit: vi.fn(async (limiter: unknown, key: string) => {
    state.limiters.push(limiter);
    state.keys.push(key);
    return state.limited ? NextResponse.json({ success: false, error: 'Too many requests. Please try again later.', retryAfter: 30 }, { status: 429 }) : null;
  }),
}));
vi.mock('@/lib/authz', () => ({
  hasCustomerBearer: () => state.customerTyp,
  requirePartnerToken: () => state.partner ?? NextResponse.json({ success: false }, { status: 401 }),
}));
vi.mock('@/lib/customerAuth/service', () => ({
  verifyCustomerAccessToken: (token: string) => {
    if (token !== 'good-customer') throw new Error('invalid');
    return { userId: 'cust1' };
  },
}));
vi.mock('@/lib/geo/geocode', () => {
  class GeocodeUnavailableError extends Error {}
  return {
    GeocodeUnavailableError,
    forwardGeocode: vi.fn(),
    reverseGeocode: vi.fn(),
  };
});

import { forwardGeocode, GeocodeUnavailableError, reverseGeocode } from '@/lib/geo/geocode';
import { GET as geocodeGET } from '@/app/api/geo/geocode/route';
import { GET as reverseGET } from '@/app/api/geo/reverse-geocode/route';

const PLACE = { label: 'Station Road, Haldwani, Uttarakhand, 263139', lat: 29.2183, lng: 79.513, address: { street: 'Station Road', city: 'Haldwani', state: 'Uttarakhand', zipCode: '263139' } };

const req = (path: string, headers: Record<string, string> = {}) => new NextRequest(`http://localhost${path}`, { headers: { 'x-forwarded-for': '203.0.113.9', ...headers } });

async function call(handler: (r: NextRequest) => Promise<Response>, path: string, headers?: Record<string, string>) {
  const res = await handler(req(path, headers));
  return { status: res.status, data: await res.json() };
}

beforeEach(() => {
  state.limited = false;
  state.keys = [];
  state.limiters = [];
  state.partner = null;
  state.customerTyp = false;
  vi.mocked(forwardGeocode).mockReset().mockResolvedValue([PLACE]);
  vi.mocked(reverseGeocode).mockReset().mockResolvedValue(PLACE);
});

describe('GET /api/geo/geocode', () => {
  it.each([
    ['/api/geo/geocode'],
    ['/api/geo/geocode?q='],
    ['/api/geo/geocode?q=%20a%20'],
    [`/api/geo/geocode?q=${'x'.repeat(201)}`],
    ['/api/geo/geocode?q=haldwani&limit=0'],
    ['/api/geo/geocode?q=haldwani&limit=11'],
    ['/api/geo/geocode?q=haldwani&limit=2.5'],
  ])('400 for %s', async (path) => {
    const { status, data } = await call(geocodeGET, path);
    expect(status).toBe(400);
    expect(data.success).toBe(false);
    expect(typeof data.error).toBe('string');
    expect(forwardGeocode).not.toHaveBeenCalled();
    expect(state.keys).toEqual([]);
  });

  it('returns { success, results } in the app contract', async () => {
    const { status, data } = await call(geocodeGET, '/api/geo/geocode?q=station%20road&limit=3');
    expect(status).toBe(200);
    expect(data).toEqual({ success: true, results: [PLACE] });
    expect(forwardGeocode).toHaveBeenCalledWith('station road', 3);
    expect(state.limiters).toEqual([{ name: 'geocode' }]);
    expect(state.keys).toEqual(['ip:203.0.113.9']);
  });

  it('429 when the caller is over the limit, without geocoding', async () => {
    state.limited = true;
    const { status, data } = await call(geocodeGET, '/api/geo/geocode?q=haldwani');
    expect(status).toBe(429);
    expect(data.success).toBe(false);
    expect(forwardGeocode).not.toHaveBeenCalled();
  });

  it('503 when every provider failed', async () => {
    vi.mocked(forwardGeocode).mockRejectedValue(new GeocodeUnavailableError());
    const { status, data } = await call(geocodeGET, '/api/geo/geocode?q=haldwani');
    expect(status).toBe(503);
    expect(data.success).toBe(false);
  });

  it('limits a valid partner token per user and an invalid customer token per IP (never rejected)', async () => {
    state.partner = { userId: 'p-user', partnerId: 'p1' };
    expect((await call(geocodeGET, '/api/geo/geocode?q=haldwani', { authorization: 'Bearer partner-token' })).status).toBe(200);
    state.partner = null;
    state.customerTyp = true;
    expect((await call(geocodeGET, '/api/geo/geocode?q=haldwani', { authorization: 'Bearer good-customer' })).status).toBe(200);
    expect((await call(geocodeGET, '/api/geo/geocode?q=haldwani', { authorization: 'Bearer forged' })).status).toBe(200);
    expect(state.keys).toEqual(['partner:p-user', 'user:cust1', 'ip:203.0.113.9']);
  });
});

describe('GET /api/geo/reverse-geocode', () => {
  it.each([
    ['/api/geo/reverse-geocode'],
    ['/api/geo/reverse-geocode?lat=29.2'],
    ['/api/geo/reverse-geocode?lng=79.5'],
    ['/api/geo/reverse-geocode?lat=&lng='],
    ['/api/geo/reverse-geocode?lat=91&lng=79.5'],
    ['/api/geo/reverse-geocode?lat=29.2&lng=-181'],
    ['/api/geo/reverse-geocode?lat=abc&lng=79.5'],
    ['/api/geo/reverse-geocode?lat=Infinity&lng=79.5'],
  ])('400 for %s', async (path) => {
    const { status, data } = await call(reverseGET, path);
    expect(status).toBe(400);
    expect(data.success).toBe(false);
    expect(reverseGeocode).not.toHaveBeenCalled();
  });

  it('returns { success, result } in the app contract', async () => {
    const { status, data } = await call(reverseGET, '/api/geo/reverse-geocode?lat=29.218349&lng=79.512961');
    expect(status).toBe(200);
    expect(data).toEqual({ success: true, result: PLACE });
    expect(reverseGeocode).toHaveBeenCalledWith(29.218349, 79.512961);
    expect(state.limiters).toEqual([{ name: 'reverse' }]);
  });

  it('result is null when nothing is at the point', async () => {
    vi.mocked(reverseGeocode).mockResolvedValue(null);
    expect((await call(reverseGET, '/api/geo/reverse-geocode?lat=0.5&lng=0.5')).data).toEqual({ success: true, result: null });
  });

  it('429 when over the limit and 503 when every provider failed', async () => {
    state.limited = true;
    expect((await call(reverseGET, '/api/geo/reverse-geocode?lat=29.2&lng=79.5')).status).toBe(429);
    expect(reverseGeocode).not.toHaveBeenCalled();
    state.limited = false;
    vi.mocked(reverseGeocode).mockRejectedValue(new GeocodeUnavailableError());
    expect((await call(reverseGET, '/api/geo/reverse-geocode?lat=29.2&lng=79.5')).status).toBe(503);
  });
});
