import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit, geocodeRateLimit } from '@/lib/ratelimit';
import { forwardGeocode, GeocodeUnavailableError } from '@/lib/geo/geocode';
import { geoCallerKey } from '@/lib/geo/caller';
import { withRequestLogger } from '@/lib/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_QUERY = 200;

/**
 * GET /api/geo/geocode?q=<text>[&limit=1..10]: address search (Photon, then Nominatim; India bias).
 * Public, used by the website and the apps (a bearer token is optional and only changes the rate
 * limit key). Search on submit only: never call this on every keystroke (Nominatim policy).
 *
 * 200 { success: true, results: [{ label, lat, lng, address: { street, city, state, zipCode } }] }
 * 400 { success: false, error }   missing / too short / too long q, bad limit
 * 429 { success: false, error, retryAfter }
 * 503 { success: false, error }   every provider failed
 */
export async function GET(req: NextRequest) {
  const q = (req.nextUrl.searchParams.get('q') ?? '').trim();
  if (q.length < 2) return NextResponse.json({ success: false, error: 'Type at least 2 characters to search.' }, { status: 400 });
  if (q.length > MAX_QUERY) return NextResponse.json({ success: false, error: `Search text is limited to ${MAX_QUERY} characters.` }, { status: 400 });
  const rawLimit = req.nextUrl.searchParams.get('limit');
  const limit = rawLimit === null ? 5 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) return NextResponse.json({ success: false, error: 'limit must be a whole number from 1 to 10.' }, { status: 400 });

  const limited = await checkRateLimit(geocodeRateLimit, await geoCallerKey(req));
  if (limited) return limited;

  try {
    const results = await forwardGeocode(q, limit);
    return NextResponse.json({ success: true, results }, { headers: { 'Cache-Control': 'private, max-age=3600' } });
  } catch (err) {
    if (err instanceof GeocodeUnavailableError) {
      return NextResponse.json({ success: false, error: 'Address search is unavailable right now. Try again in a moment.' }, { status: 503, headers: { 'Retry-After': '5' } });
    }
    withRequestLogger(req).error({ err }, 'geocode failed');
    return NextResponse.json({ success: false, error: 'Address search failed.' }, { status: 500 });
  }
}
