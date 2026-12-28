import 'server-only';
/**
 * Address search and pin → address for the website and the partner / customer apps
 * (GET /api/geo/geocode, GET /api/geo/reverse-geocode). Same chain as CampusFleet: Photon (komoot)
 * first, Nominatim (OpenStreetMap) as fallback. No paid API. See docs/MAPS.md.
 *
 * Usage policies we follow:
 * - photon.komoot.io: fair use, heavy use is throttled, no availability guarantee.
 * - nominatim.openstreetmap.org: at most 1 request/s for the whole app, identifying User-Agent,
 *   results cached, no autocomplete. Our search boxes search on submit only; Nominatim is asked only
 *   when Photon fails or finds nothing, behind a global 1 req/s slot in Redis (skipped, not queued,
 *   when the slot is taken).
 * PHOTON_URL / NOMINATIM_URL switch to another (self-hosted) server; "off" disables one.
 */
import { createHash } from 'crypto';
import { redis } from '@/lib/jobStore';
import { logger } from '@/lib/logger';

export type GeocodeProvider = 'photon' | 'nominatim';

import type { GeoResult } from './types';

export type { GeoAddress, GeoResult } from './types';

export const GEOCODE_TTL_SECONDS = 30 * 24 * 60 * 60;
export const GEOCODE_MISS_TTL_SECONDS = 24 * 60 * 60;
export const NOMINATIM_SLOT_KEY = 'geo:slot:nominatim';
const NOMINATIM_INTERVAL_MS = 1000;
const TIMEOUT_MS = 5000;

/** Every configured provider failed (network, HTTP error, busy): nothing to cache, the route answers 503. */
export class GeocodeUnavailableError extends Error {
  constructor() {
    super('Address lookup is unavailable right now');
    this.name = 'GeocodeUnavailableError';
  }
}

/* ───────────────────────────── Configuration ───────────────────────────── */

function base(value: string | undefined, fallback: string): string | null {
  const v = (value ?? '').trim() || fallback;
  return v.toLowerCase() === 'off' ? null : v.replace(/\/+$/, '');
}
const photonBase = () => base(process.env.PHOTON_URL, 'https://photon.komoot.io');
const nominatimBase = () => base(process.env.NOMINATIM_URL, 'https://nominatim.openstreetmap.org');

export function geocodeProviderChain(): GeocodeProvider[] {
  const chain: GeocodeProvider[] = [];
  if (photonBase()) chain.push('photon');
  if (nominatimBase()) chain.push('nominatim');
  return chain;
}

/** ISO country code results must be in (default "in"); empty string = any country. */
export function geocodeCountry(): string {
  const v = process.env.GEOCODE_COUNTRY;
  return (v === undefined ? 'in' : v).trim().toLowerCase();
}

/** Optional bias box `minLon,minLat,maxLon,maxLat` (GEOCODE_VIEWBOX); null when unset or invalid. */
export function geocodeViewbox(): [number, number, number, number] | null {
  const parts = (process.env.GEOCODE_VIEWBOX || '').split(',').map((p) => Number(p.trim()));
  if (parts.length === 4 && parts.every(Number.isFinite) && parts[0] < parts[2] && parts[1] < parts[3]) {
    return parts as [number, number, number, number];
  }
  return null;
}

/** Identifying User-Agent for OSM services (Nominatim policy). */
export function geoUserAgent(): string {
  const contact = (process.env.GEO_CONTACT_EMAIL || '').trim();
  return contact ? `FunPrinting/1.0 (${contact})` : 'FunPrinting/1.0 (+https://funprintingstore.vercel.app)';
}

/* ───────────────────────────── Cache ───────────────────────────── */

/** Lower-case, NFKC, single spaces, no surrounding punctuation, max 200 chars. */
export function normaliseGeocodeQuery(q: string): string {
  return q
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u00a0]+/g, ' ')
    .replace(/^[\s,.;:!?-]+|[\s,.;:!?-]+$/g, '')
    .slice(0, 200);
}

export function geocodeCacheKey(normalised: string, limit: number, chain: GeocodeProvider[]): string {
  const parts = [chain.join('>'), geocodeCountry(), (geocodeViewbox() ?? []).join(','), String(limit), normalised];
  return `geo:gc:v1:${createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32)}`;
}

/** Coordinates are rounded to 4 decimals (about 11 m) so nearby pins share one entry. */
export const roundCoord = (n: number) => Math.round(n * 1e4) / 1e4;

export function reverseGeocodeCacheKey(lat: number, lng: number, chain: GeocodeProvider[]): string {
  return `geo:rgc:v1:${chain.join('>')}:${geocodeCountry()}:${roundCoord(lat).toFixed(4)},${roundCoord(lng).toFixed(4)}`;
}

async function cacheGet<T>(key: string): Promise<T | null> {
  try {
    return ((await redis.get<T>(key)) ?? null) as T | null;
  } catch (err) {
    logger.warn({ err, key }, 'geocode cache read failed');
    return null;
  }
}

async function cacheSet(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  try {
    await redis.set(key, value, { ex: ttlSeconds });
  } catch (err) {
    logger.warn({ err, key }, 'geocode cache write failed');
  }
}

/**
 * One Nominatim request per second across every server instance (Redis SET NX PX). Never waits:
 * when the slot is taken, or Redis is unreachable, the call is skipped.
 */
export async function takeNominatimSlot(): Promise<boolean> {
  try {
    return Boolean(await redis.set(NOMINATIM_SLOT_KEY, 1, { nx: true, px: NOMINATIM_INTERVAL_MS }));
  } catch {
    return false;
  }
}

/* ───────────────────────────── Providers ───────────────────────────── */

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const firstOf = (...v: unknown[]) => v.map(str).find(Boolean) ?? '';

function dedupe(parts: string[]): string[] {
  const out: string[] = [];
  for (const p of parts) if (p && !out.some((o) => o.toLowerCase() === p.toLowerCase())) out.push(p);
  return out;
}

function photonResult(f: any): GeoResult | null {
  const props = f?.properties || {};
  const [lng, lat] = f?.geometry?.coordinates || [];
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const road = props.housenumber && props.street ? `${props.housenumber} ${props.street}` : str(props.street);
  const city = firstOf(props.city, props.town, props.village, props.district, props.county);
  const street = dedupe([props.name !== city ? str(props.name) : '', road, str(props.locality), props.district !== city ? str(props.district) : '']).join(', ');
  const address = { street, city, state: str(props.state), zipCode: str(props.postcode) };
  const label = dedupe([street, city, address.state, address.zipCode].filter(Boolean)).join(', ');
  return label ? { label, lat, lng, address } : null;
}

function photonCountryOk(f: any, country: string): boolean {
  const cc = str(f?.properties?.countrycode).toLowerCase();
  return !country || !cc || cc === country;
}

async function getJson(url: string, extraHeaders: Record<string, string> = {}): Promise<any> {
  const res = await fetch(url, {
    headers: { 'User-Agent': geoUserAgent(), Accept: 'application/json', ...extraHeaders },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function photonSearch(query: string, limit: number): Promise<GeoResult[]> {
  const params = new URLSearchParams({ q: query, limit: String(Math.min(limit * 2, 20)), lang: 'en' });
  const box = geocodeViewbox();
  if (box) {
    params.set('lat', ((box[1] + box[3]) / 2).toFixed(4));
    params.set('lon', ((box[0] + box[2]) / 2).toFixed(4));
  }
  const data = await getJson(`${photonBase()}/api/?${params}`);
  const country = geocodeCountry();
  const out: GeoResult[] = [];
  for (const f of data?.features || []) {
    if (!photonCountryOk(f, country)) continue;
    const r = photonResult(f);
    if (r) out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}

async function photonReverse(lat: number, lng: number): Promise<GeoResult | null> {
  const data = await getJson(`${photonBase()}/reverse?lat=${lat}&lon=${lng}&lang=en`);
  const f = (data?.features || []).find((x: any) => photonCountryOk(x, geocodeCountry()));
  const r = f ? photonResult(f) : null;
  // The pin is where the user put it, not where the matched building is.
  return r ? { ...r, lat, lng } : null;
}

function nominatimResult(item: any): GeoResult | null {
  const lat = parseFloat(item?.lat);
  const lng = parseFloat(item?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const a = item.address || {};
  const road = a.house_number && a.road ? `${a.house_number} ${a.road}` : str(a.road || a.pedestrian);
  const city = firstOf(a.city, a.town, a.village, a.municipality, a.county, a.state_district);
  const street = dedupe([str(item.name), road, firstOf(a.neighbourhood, a.suburb, a.residential, a.city_district)].filter((p) => p && p !== city)).join(', ');
  const address = { street, city, state: str(a.state), zipCode: str(a.postcode) };
  const label = dedupe([street, city, address.state, address.zipCode].filter(Boolean)).join(', ') || str(item.display_name);
  return label ? { label, lat, lng, address } : null;
}

async function nominatimGet(path: string): Promise<any> {
  if (!(await takeNominatimSlot())) throw new Error('Nominatim busy (1 request per second)');
  return getJson(`${nominatimBase()}${path}`, { 'Accept-Language': 'en' });
}

async function nominatimSearch(query: string, limit: number): Promise<GeoResult[]> {
  const params = new URLSearchParams({ format: 'jsonv2', q: query, limit: String(limit), addressdetails: '1' });
  const country = geocodeCountry();
  if (country) params.set('countrycodes', country);
  const box = geocodeViewbox();
  if (box) {
    params.set('viewbox', box.join(','));
    params.set('bounded', '0');
  }
  const data = await nominatimGet(`/search?${params}`);
  return Array.isArray(data) ? data.map(nominatimResult).filter((r): r is GeoResult => Boolean(r)).slice(0, limit) : [];
}

async function nominatimReverse(lat: number, lng: number): Promise<GeoResult | null> {
  const data = await nominatimGet(`/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`);
  if (!data || data.error) return null;
  const country = geocodeCountry();
  if (country && data.address?.country_code && String(data.address.country_code).toLowerCase() !== country) return null;
  const r = nominatimResult(data);
  return r ? { ...r, lat, lng } : null;
}

const searchers: Record<GeocodeProvider, (q: string, limit: number) => Promise<GeoResult[]>> = {
  photon: photonSearch,
  nominatim: nominatimSearch,
};
const reversers: Record<GeocodeProvider, (lat: number, lng: number) => Promise<GeoResult | null>> = {
  photon: photonReverse,
  nominatim: nominatimReverse,
};

/* ───────────────────────────── Public API ───────────────────────────── */

/**
 * Places matching `query`, best first (the first provider with results wins). Cached 30 days;
 * a real "no match" is cached 1 day. Throws GeocodeUnavailableError when every provider failed.
 */
export async function forwardGeocode(query: string, limit = 5): Promise<GeoResult[]> {
  const normalised = normaliseGeocodeQuery(query);
  if (normalised.length < 2) return [];
  const chain = geocodeProviderChain();
  if (!chain.length) throw new GeocodeUnavailableError();
  const key = geocodeCacheKey(normalised, limit, chain);
  const cached = await cacheGet<{ results: GeoResult[] }>(key);
  if (cached && Array.isArray(cached.results)) return cached.results;

  let answered = false;
  for (const provider of chain) {
    try {
      const results = await searchers[provider](normalised, limit);
      answered = true;
      if (results.length) {
        await cacheSet(key, { results }, GEOCODE_TTL_SECONDS);
        return results;
      }
    } catch (err) {
      logger.warn({ provider, err: (err as Error)?.message }, 'geocode provider failed');
    }
  }
  if (!answered) throw new GeocodeUnavailableError();
  await cacheSet(key, { results: [] }, GEOCODE_MISS_TTL_SECONDS);
  return [];
}

/**
 * The address at a point (rounded to 4 decimals). Null when nothing is there. Cached 30 days
 * (no match: 1 day). Throws GeocodeUnavailableError when every provider failed.
 */
export async function reverseGeocode(latitude: number, longitude: number): Promise<GeoResult | null> {
  const lat = roundCoord(latitude);
  const lng = roundCoord(longitude);
  const chain = geocodeProviderChain();
  if (!chain.length) throw new GeocodeUnavailableError();
  const key = reverseGeocodeCacheKey(lat, lng, chain);
  const cached = await cacheGet<{ result: GeoResult | null }>(key);
  if (cached && 'result' in cached) return cached.result;

  let answered = false;
  for (const provider of chain) {
    try {
      const result = await reversers[provider](lat, lng);
      answered = true;
      if (result) {
        await cacheSet(key, { result }, GEOCODE_TTL_SECONDS);
        return result;
      }
    } catch (err) {
      logger.warn({ provider, err: (err as Error)?.message }, 'reverse geocode provider failed');
    }
  }
  if (!answered) throw new GeocodeUnavailableError();
  await cacheSet(key, { result: null }, GEOCODE_MISS_TTL_SECONDS);
  return null;
}
