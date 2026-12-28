/** Browser calls to our geo endpoints (never to Photon / Nominatim directly). */
import type { GeocodeResponse, GeoResult, ReverseGeocodeResponse } from './types';

export type { GeoAddress, GeoResult } from './types';

async function getJson<T extends { success: boolean }>(url: string, failure: string): Promise<T & { success: true }> {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data?.success) {
    throw new Error(res.status === 429 ? 'Too many searches. Wait a minute and try again.' : data?.error || failure);
  }
  return data as T & { success: true };
}

export async function searchAddress(q: string): Promise<GeoResult[]> {
  const data = await getJson<GeocodeResponse>(`/api/geo/geocode?q=${encodeURIComponent(q)}`, 'Address search failed.');
  return 'results' in data ? data.results : [];
}

export async function reverseGeocodeClient(p: { lat: number; lng: number }): Promise<GeoResult | null> {
  const data = await getJson<ReverseGeocodeResponse>(`/api/geo/reverse-geocode?lat=${p.lat.toFixed(6)}&lng=${p.lng.toFixed(6)}`, 'Address lookup failed.');
  return 'result' in data ? data.result : null;
}
