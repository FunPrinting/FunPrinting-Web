import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit, reverseGeocodeRateLimit } from '@/lib/ratelimit';
import { GeocodeUnavailableError, reverseGeocode } from '@/lib/geo/geocode';
import { geoCallerKey } from '@/lib/geo/caller';
import { withRequestLogger } from '@/lib/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A finite number within ±max, or null. Empty strings are not 0. */
function coord(raw: string | null, max: number): number | null {
  if (raw === null || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && Math.abs(n) <= max ? n : null;
}

/**
 * GET /api/geo/reverse-geocode?lat=<-90..90>&lng=<-180..180>: the address at a pin (rounded to
 * 4 decimals, about 11 m). Public like /api/geo/geocode (bearer token optional).
 *
 * 200 { success: true, result: { label, lat, lng, address: { street, city, state, zipCode } } | null }
 * 400 { success: false, error }   missing or out-of-range lat / lng
 * 429 { success: false, error, retryAfter }
 * 503 { success: false, error }   every provider failed
 */
export async function GET(req: NextRequest) {
  const lat = coord(req.nextUrl.searchParams.get('lat'), 90);
  const lng = coord(req.nextUrl.searchParams.get('lng'), 180);
  if (lat === null || lng === null) {
    return NextResponse.json({ success: false, error: 'lat (-90 to 90) and lng (-180 to 180) are required.' }, { status: 400 });
  }

  const limited = await checkRateLimit(reverseGeocodeRateLimit, await geoCallerKey(req));
  if (limited) return limited;

  try {
    const result = await reverseGeocode(lat, lng);
    return NextResponse.json({ success: true, result }, { headers: { 'Cache-Control': 'private, max-age=3600' } });
  } catch (err) {
    if (err instanceof GeocodeUnavailableError) {
      return NextResponse.json({ success: false, error: 'Address lookup is unavailable right now. Try again in a moment.' }, { status: 503, headers: { 'Retry-After': '5' } });
    }
    withRequestLogger(req).error({ err }, 'reverse geocode failed');
    return NextResponse.json({ success: false, error: 'Address lookup failed.' }, { status: 500 });
  }
}
