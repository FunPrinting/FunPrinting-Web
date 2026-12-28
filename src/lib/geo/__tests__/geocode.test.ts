import { beforeEach, describe, expect, it, vi } from 'vitest';

/** In-memory stand-in for the Upstash client: get / set with ex, nx + px. */
const fake = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  const sets: Array<{ key: string; value: unknown; opts?: Record<string, unknown> }> = [];
  const redis = {
    get: vi.fn(async (key: string) => (store.has(key) ? store.get(key) : null)),
    set: vi.fn(async (key: string, value: unknown, opts?: { nx?: boolean; ex?: number; px?: number }) => {
      sets.push({ key, value, opts });
      if (opts?.nx && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    }),
  };
  return { store, sets, redis };
});
vi.mock('@/lib/jobStore', () => ({ redis: fake.redis }));

import {
  forwardGeocode,
  GEOCODE_MISS_TTL_SECONDS,
  GEOCODE_TTL_SECONDS,
  GeocodeUnavailableError,
  geocodeCacheKey,
  NOMINATIM_SLOT_KEY,
  reverseGeocode,
  reverseGeocodeCacheKey,
} from '@/lib/geo/geocode';

type Call = { url: URL; headers: Record<string, string> };
let calls: Call[] = [];

function photonFeature(props: Record<string, unknown>, lng = 79.513, lat = 29.2183) {
  return { type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties: props };
}
const PHOTON_OK = {
  features: [
    photonFeature({ name: 'Copy Corner', street: 'Station Road', city: 'Haldwani', state: 'Uttarakhand', postcode: '263139', countrycode: 'IN' }),
    photonFeature({ name: 'Haldwani', city: 'Haldwani', state: 'Province 7', countrycode: 'NP' }, 80.1, 28.9),
  ],
};
const NOMINATIM_OK = [
  {
    lat: '29.2190',
    lon: '79.5120',
    name: 'Station Road',
    display_name: 'Station Road, Haldwani, Nainital, Uttarakhand, 263139, India',
    address: { road: 'Station Road', city: 'Haldwani', state: 'Uttarakhand', postcode: '263139', country_code: 'in' },
  },
];

/** Routes fetch by host: photon.test / nominatim.test, each a status + body or a thrown error. */
function stubFetch(handlers: { photon?: () => unknown; nominatim?: () => unknown }) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      calls.push({ url, headers: Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {})) });
      const h = url.hostname.startsWith('photon') ? handlers.photon : handlers.nominatim;
      if (!h) throw new Error(`unexpected fetch ${url}`);
      const out = h() as { status?: number; body?: unknown } | Error;
      if (out instanceof Error) throw out;
      return new Response(JSON.stringify(out.body ?? null), { status: out.status ?? 200 });
    })
  );
}
const ok = (body: unknown) => () => ({ body });
const fail = (status = 500) => () => ({ status, body: { error: 'down' } });

const ttlOf = (key: string) => fake.sets.find((s) => s.key === key)?.opts?.ex;

beforeEach(() => {
  fake.store.clear();
  fake.sets.length = 0;
  calls = [];
  vi.stubEnv('PHOTON_URL', 'https://photon.test');
  vi.stubEnv('NOMINATIM_URL', 'https://nominatim.test/');
  vi.stubEnv('GEOCODE_COUNTRY', 'in');
  vi.stubEnv('GEOCODE_VIEWBOX', '');
  vi.stubEnv('GEO_CONTACT_EMAIL', 'maps@funprinting.example');
});

describe('forwardGeocode provider chain', () => {
  it('uses Photon when it answers, drops other countries, and caches for 30 days', async () => {
    stubFetch({ photon: ok(PHOTON_OK) });
    const results = await forwardGeocode('  Copy Corner, Haldwani ');
    expect(results).toEqual([
      {
        label: 'Copy Corner, Station Road, Haldwani, Uttarakhand, 263139',
        lat: 29.2183,
        lng: 79.513,
        address: { street: 'Copy Corner, Station Road', city: 'Haldwani', state: 'Uttarakhand', zipCode: '263139' },
      },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].url.origin + calls[0].url.pathname).toBe('https://photon.test/api/');
    expect(calls[0].url.searchParams.get('q')).toBe('copy corner, haldwani');
    expect(calls[0].headers['User-Agent']).toBe('FunPrinting/1.0 (maps@funprinting.example)');
    const key = geocodeCacheKey('copy corner, haldwani', 5, ['photon', 'nominatim']);
    expect(key).toMatch(/^geo:gc:v1:[0-9a-f]{32}$/);
    expect(fake.store.get(key)).toEqual({ results });
    expect(ttlOf(key)).toBe(GEOCODE_TTL_SECONDS);
    expect(GEOCODE_TTL_SECONDS).toBe(30 * 24 * 3600);
  });

  it('falls back to Nominatim when Photon fails, with country, User-Agent and the 1 req/s slot', async () => {
    stubFetch({ photon: fail(502), nominatim: ok(NOMINATIM_OK) });
    const results = await forwardGeocode('station road haldwani');
    expect(results).toEqual([
      {
        label: 'Station Road, Haldwani, Uttarakhand, 263139',
        lat: 29.219,
        lng: 79.512,
        address: { street: 'Station Road', city: 'Haldwani', state: 'Uttarakhand', zipCode: '263139' },
      },
    ]);
    const nom = calls.find((c) => c.url.hostname === 'nominatim.test')!;
    expect(nom.url.pathname).toBe('/search');
    expect(nom.url.searchParams.get('countrycodes')).toBe('in');
    expect(nom.url.searchParams.get('format')).toBe('jsonv2');
    expect(nom.url.searchParams.has('viewbox')).toBe(false);
    expect(nom.headers['User-Agent']).toBe('FunPrinting/1.0 (maps@funprinting.example)');
    expect(fake.sets.find((s) => s.key === NOMINATIM_SLOT_KEY)?.opts).toEqual({ nx: true, px: 1000 });
  });

  it('also asks Nominatim when Photon finds nothing in the country', async () => {
    stubFetch({ photon: ok({ features: [PHOTON_OK.features[1]] }), nominatim: ok(NOMINATIM_OK) });
    expect(await forwardGeocode('haldwani')).toHaveLength(1);
    expect(calls.map((c) => c.url.hostname)).toEqual(['photon.test', 'nominatim.test']);
  });

  it('throws GeocodeUnavailableError without any request when both providers are off', async () => {
    vi.stubEnv('PHOTON_URL', 'off');
    vi.stubEnv('NOMINATIM_URL', 'OFF');
    stubFetch({});
    await expect(forwardGeocode('haldwani')).rejects.toBeInstanceOf(GeocodeUnavailableError);
    expect(calls).toHaveLength(0);
  });

  it('skips Photon when it is off', async () => {
    vi.stubEnv('PHOTON_URL', 'off');
    stubFetch({ nominatim: ok(NOMINATIM_OK) });
    expect(await forwardGeocode('haldwani')).toHaveLength(1);
    expect(calls.map((c) => c.url.hostname)).toEqual(['nominatim.test']);
  });

  it('caches a real "no match" for 1 day and serves repeats from the cache', async () => {
    stubFetch({ photon: ok({ features: [] }), nominatim: ok([]) });
    expect(await forwardGeocode('nowhere at all')).toEqual([]);
    const key = geocodeCacheKey('nowhere at all', 5, ['photon', 'nominatim']);
    expect(ttlOf(key)).toBe(GEOCODE_MISS_TTL_SECONDS);
    expect(GEOCODE_MISS_TTL_SECONDS).toBe(24 * 3600);
    calls = [];
    expect(await forwardGeocode('Nowhere  at all.')).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('does not cache when every provider failed', async () => {
    stubFetch({ photon: () => new Error('network'), nominatim: fail(503) });
    await expect(forwardGeocode('haldwani')).rejects.toBeInstanceOf(GeocodeUnavailableError);
    expect(fake.sets.filter((s) => s.key.startsWith('geo:gc:'))).toHaveLength(0);
  });

  it('skips Nominatim (no request, no waiting) when the global slot is taken', async () => {
    fake.store.set(NOMINATIM_SLOT_KEY, 1);
    stubFetch({ photon: fail(500), nominatim: ok(NOMINATIM_OK) });
    const started = Date.now();
    await expect(forwardGeocode('haldwani')).rejects.toBeInstanceOf(GeocodeUnavailableError);
    expect(Date.now() - started).toBeLessThan(500);
    expect(calls.map((c) => c.url.hostname)).toEqual(['photon.test']);
  });

  it('skips Nominatim when Redis cannot give a slot', async () => {
    fake.redis.set.mockImplementationOnce(async () => {
      throw new Error('redis down');
    });
    stubFetch({ photon: () => new Error('network'), nominatim: ok(NOMINATIM_OK) });
    // First set call is the slot (Photon fails before any cache write).
    await expect(forwardGeocode('haldwani')).rejects.toBeInstanceOf(GeocodeUnavailableError);
    expect(calls.map((c) => c.url.hostname)).toEqual(['photon.test']);
  });

  it('biases Photon and Nominatim with GEOCODE_VIEWBOX and keys the cache on it', async () => {
    vi.stubEnv('GEOCODE_VIEWBOX', '77.5,28.7,81.1,31.5');
    const withBox = geocodeCacheKey('haldwani', 5, ['photon', 'nominatim']);
    stubFetch({ photon: fail(500), nominatim: ok(NOMINATIM_OK) });
    await forwardGeocode('haldwani');
    expect(calls[0].url.searchParams.get('lat')).toBe('30.1000');
    expect(calls[0].url.searchParams.get('lon')).toBe('79.3000');
    expect(calls[1].url.searchParams.get('viewbox')).toBe('77.5,28.7,81.1,31.5');
    vi.stubEnv('GEOCODE_VIEWBOX', '');
    expect(geocodeCacheKey('haldwani', 5, ['photon', 'nominatim'])).not.toBe(withBox);
  });

  it('sends a User-Agent without contact when GEO_CONTACT_EMAIL is unset', async () => {
    vi.stubEnv('GEO_CONTACT_EMAIL', '');
    stubFetch({ photon: ok(PHOTON_OK) });
    await forwardGeocode('copy corner');
    expect(calls[0].headers['User-Agent']).toMatch(/^FunPrinting\/1\.0 \(\+https:\/\//);
  });

  it('returns nothing for queries shorter than 2 characters', async () => {
    stubFetch({});
    expect(await forwardGeocode(' , ')).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe('reverseGeocode', () => {
  it('rounds the point to 4 decimals for the request, the cache key and the result', async () => {
    stubFetch({ photon: ok({ features: [photonFeature({ name: 'Copy Corner', street: 'Station Road', city: 'Haldwani', state: 'Uttarakhand', postcode: '263139', countrycode: 'IN' }, 79.51, 29.22)] }) });
    const result = await reverseGeocode(29.218349, 79.512961);
    expect(calls[0].url.pathname).toBe('/reverse');
    expect(calls[0].url.searchParams.get('lat')).toBe('29.2183');
    expect(calls[0].url.searchParams.get('lon')).toBe('79.513');
    expect(result).toMatchObject({ lat: 29.2183, lng: 79.513, address: { city: 'Haldwani', zipCode: '263139' } });
    const key = reverseGeocodeCacheKey(29.218349, 79.512961, ['photon', 'nominatim']);
    expect(key).toBe('geo:rgc:v1:photon>nominatim:in:29.2183,79.5130');
    expect(ttlOf(key)).toBe(GEOCODE_TTL_SECONDS);
    // A pin a few metres away hits the same entry.
    calls = [];
    expect(await reverseGeocode(29.21831, 79.51297)).toEqual(result);
    expect(calls).toHaveLength(0);
  });

  it('falls back to Nominatim and drops results outside the country', async () => {
    stubFetch({ photon: fail(500), nominatim: ok({ ...NOMINATIM_OK[0], address: { ...NOMINATIM_OK[0].address, country_code: 'np' } }) });
    expect(await reverseGeocode(28.9, 80.1)).toBeNull();
    const key = reverseGeocodeCacheKey(28.9, 80.1, ['photon', 'nominatim']);
    expect(fake.store.get(key)).toEqual({ result: null });
    expect(ttlOf(key)).toBe(GEOCODE_MISS_TTL_SECONDS);
    const nom = calls.find((c) => c.url.hostname === 'nominatim.test')!;
    expect(nom.url.pathname).toBe('/reverse');
    expect(nom.headers['User-Agent']).toBe('FunPrinting/1.0 (maps@funprinting.example)');
  });

  it('throws GeocodeUnavailableError (nothing cached) when every provider failed', async () => {
    stubFetch({ photon: fail(500), nominatim: fail(500) });
    await expect(reverseGeocode(29.2, 79.5)).rejects.toBeInstanceOf(GeocodeUnavailableError);
    expect(fake.sets.filter((s) => s.key.startsWith('geo:rgc:'))).toHaveLength(0);
  });
});
