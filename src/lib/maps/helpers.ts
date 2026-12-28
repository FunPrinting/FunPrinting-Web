/**
 * Pure map helpers (no browser or MapLibre dependency), shared by src/components/maps/** and unit-tested
 * in src/lib/maps/__tests__/helpers.test.ts. Coordinates are { lat, lng } here; MapLibre wants [lng, lat].
 */

export interface LatLng {
  lat: number;
  lng: number;
}

export const DEFAULT_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
export const DEFAULT_DARK_STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';
export const MAP_ATTRIBUTION =
  '<a href="https://openfreemap.org" target="_blank" rel="noopener">© OpenFreeMap</a> ' +
  '<a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">© OpenMapTiles</a> ' +
  '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>';

/** Haldwani: where the first shops are. Used only when there is nothing else to centre on. */
export const DEFAULT_CENTER: LatLng = { lat: 29.2219, lng: 79.5118 };

export type MapMode = 'light' | 'dark';

/** Style URL for light / dark. NEXT_PUBLIC_MAP_STYLE_URL / _DARK_URL override (https only). */
export function styleUrlFor(
  mode: MapMode,
  env: { light?: string | null; dark?: string | null } = {
    light: process.env.NEXT_PUBLIC_MAP_STYLE_URL,
    dark: process.env.NEXT_PUBLIC_MAP_STYLE_DARK_URL,
  }
): string {
  const clean = (v: string | null | undefined) => (typeof v === 'string' && /^https:\/\//i.test(v.trim()) ? v.trim() : '');
  return mode === 'dark' ? clean(env.dark) || DEFAULT_DARK_STYLE_URL : clean(env.light) || DEFAULT_STYLE_URL;
}

export const isValidLatLng = (p: Partial<LatLng> | null | undefined): p is LatLng =>
  Boolean(p) &&
  Number.isFinite(p!.lat) &&
  Number.isFinite(p!.lng) &&
  Math.abs(p!.lat as number) <= 90 &&
  Math.abs(p!.lng as number) <= 180 &&
  // [0, 0] is what an unset GeoJSON point looks like, never a shop in India.
  !(p!.lat === 0 && p!.lng === 0);

/** GeoJSON [lng, lat] to { lat, lng }, or null when it is not a usable point. */
export function fromGeoJson(coordinates: unknown): LatLng | null {
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null;
  const p = { lat: Number(coordinates[1]), lng: Number(coordinates[0]) };
  return isValidLatLng(p) ? p : null;
}

/** [[west, south], [east, north]] around the valid points, or null when there are none. */
export function boundsOf(points: Array<LatLng | null | undefined>): [[number, number], [number, number]] | null {
  let s = Infinity;
  let w = Infinity;
  let n = -Infinity;
  let e = -Infinity;
  for (const p of points) {
    if (!isValidLatLng(p)) continue;
    s = Math.min(s, p.lat);
    n = Math.max(n, p.lat);
    w = Math.min(w, p.lng);
    e = Math.max(e, p.lng);
  }
  if (!Number.isFinite(s)) return null;
  return [[w, s], [e, n]];
}

/** Padding that still leaves room on a small map (MapLibre ignores a fit whose padding is larger than the map). */
export function safePadding(pad: number, width: number, height: number) {
  const fx = width > 0 ? Math.min(1, (width * 0.8) / Math.max(1, pad * 2)) : 1;
  const fy = height > 0 ? Math.min(1, (height * 0.8) / Math.max(1, pad * 2)) : 1;
  const x = Math.floor(pad * fx);
  const y = Math.floor(pad * fy);
  return { top: y, bottom: y, left: x, right: x };
}

/** How the camera should frame the points: one point → centre + zoom, several → bounds, none → null. */
export function cameraFor(points: Array<LatLng | null | undefined>, singleZoom = 15):
  | { kind: 'center'; center: LatLng; zoom: number }
  | { kind: 'bounds'; bounds: [[number, number], [number, number]] }
  | null {
  const valid = points.filter(isValidLatLng);
  if (valid.length === 0) return null;
  const b = boundsOf(valid)!;
  // All points on (nearly) the same spot: a bounds fit would zoom to the maximum.
  if (valid.length === 1 || (Math.abs(b[1][0] - b[0][0]) < 1e-5 && Math.abs(b[1][1] - b[0][1]) < 1e-5)) {
    return { kind: 'center', center: valid[0], zoom: singleZoom };
  }
  return { kind: 'bounds', bounds: b };
}

/* ───────────────────────────── Markers ───────────────────────────── */

export type FpMarkerKind = 'shop' | 'deliveryPoint';

/** One pin on an FpMap. Plain data so a server component can pass it. */
export interface FpMarker {
  /** Unique on this map. */
  id: string;
  kind: FpMarkerKind;
  lat: number;
  lng: number;
  /** Shop or delivery point name. */
  title: string;
  /** Address, or "Delivery point of <shop>". */
  subtitle?: string;
  /** Shop QR code (/s/<code>). */
  code?: string;
  /** Short price summary, e.g. "₹6" for this order or "B&W ₹2 · Colour ₹10". */
  priceLabel?: string;
  /** Pin colour (CSS colour). */
  color?: string;
  /** The id the caller uses for this place (e.g. the ShopPicker location id). */
  refId?: string;
  /** Delivery point name, for delivery point markers. */
  deliveryPoint?: string;
}

/** Green (cheapest) → red (dearest) for a price inside [min, max]; green when there is no spread. */
export function priceColor(price: number | undefined, min: number, max: number): string {
  if (!price || !Number.isFinite(price) || max <= min) return '#10b981';
  const ratio = Math.min(1, Math.max(0, (price - min) / (max - min)));
  const r = Math.round(16 + ratio * (239 - 16));
  const g = Math.round(185 + ratio * (68 - 185));
  const b = Math.round(129 + ratio * (68 - 129));
  return `rgb(${r}, ${g}, ${b})`;
}

export const rupeeLabel = (n: number | undefined | null) =>
  typeof n === 'number' && Number.isFinite(n) && n > 0 ? `₹${Number(n.toFixed(2)).toLocaleString('en-IN')}` : undefined;

/** The shape ShopPicker (and the old MapComponent) passes: a partner or one of its shops, with delivery points. */
export interface MapPartner {
  _id: string;
  businessName: string;
  code?: string;
  location?: { coordinates?: [number, number] | number[] } | null;
  address?: { street?: string; city?: string };
  deliveryPoints?: Array<{ name: string; location?: { coordinates?: [number, number] | number[] } | null; isActive?: boolean }>;
  calculatedPrice?: number;
}

/** Marker id of a shop / delivery point, so a selection can be matched back. */
export const shopMarkerId = (partnerId: string) => `shop:${partnerId}`;
export const deliveryPointMarkerId = (partnerId: string, name: string) => `dp:${partnerId}:${name}`;

/**
 * Partners (with their delivery points) to FpMap markers. Shops without a usable location and
 * inactive delivery points are skipped. Colours follow calculatedPrice (cheapest green).
 */
export function partnersToMarkers(partners: MapPartner[]): FpMarker[] {
  const prices = partners.map((p) => p.calculatedPrice || 0).filter((p) => p > 0);
  const min = prices.length ? Math.min(...prices) : 0;
  const max = prices.length ? Math.max(...prices) : 0;
  const out: FpMarker[] = [];
  for (const p of partners) {
    const color = priceColor(p.calculatedPrice, min, max);
    const priceLabel = rupeeLabel(p.calculatedPrice);
    const shop = fromGeoJson(p.location?.coordinates);
    if (shop) {
      out.push({
        id: shopMarkerId(p._id),
        kind: 'shop',
        ...shop,
        title: p.businessName,
        subtitle: [p.address?.street, p.address?.city].filter(Boolean).join(', ') || undefined,
        code: p.code,
        priceLabel,
        color,
        refId: p._id,
      });
    }
    for (const dp of p.deliveryPoints ?? []) {
      if (dp.isActive === false) continue;
      const at = fromGeoJson(dp.location?.coordinates);
      if (!at) continue;
      out.push({
        id: deliveryPointMarkerId(p._id, dp.name),
        kind: 'deliveryPoint',
        ...at,
        title: dp.name,
        subtitle: `Delivery point of ${p.businessName}`,
        priceLabel,
        color,
        refId: p._id,
        deliveryPoint: dp.name,
      });
    }
  }
  return out;
}

/* ───────────────────────────── Links ───────────────────────────── */

/** Links that open a place in a maps app without an API key. */
export function externalMapLinks(p: LatLng, label?: string) {
  const ll = `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
  const q = label ? encodeURIComponent(label) : ll;
  return {
    google: `https://www.google.com/maps/search/?api=1&query=${ll}`,
    apple: `https://maps.apple.com/?ll=${ll}&q=${q}`,
    /** Android "open with" any maps app. */
    geo: `geo:${ll}?q=${ll}${label ? `(${encodeURIComponent(label)})` : ''}`,
  };
}

/** Google Maps search link for an address when there are no coordinates. */
export const addressMapLink = (address: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;

/* ───────────────────────────── Address forms ───────────────────────────── */

export interface AddressFields {
  street: string;
  city: string;
  state: string;
  zipCode: string;
}

/**
 * Fill an address form from a geocoder result. A field is replaced only when it is empty or still
 * holds what the previous lookup put there, so text the user typed is never overwritten.
 * Returns the new fields and the values that are still auto-filled (pass that back as `lastAuto`).
 */
export function mergeFoundAddress(
  current: AddressFields,
  found: Partial<AddressFields>,
  lastAuto: Partial<AddressFields> = {}
): { fields: AddressFields; auto: Partial<AddressFields> } {
  const fields: AddressFields = { street: current.street, city: current.city, state: current.state, zipCode: current.zipCode };
  const auto: Partial<AddressFields> = {};
  for (const k of ['street', 'city', 'state', 'zipCode'] as const) {
    let v = (found[k] ?? '').trim();
    // Indian PIN codes only (the forms validate 6 digits).
    if (k === 'zipCode') v = /^\d{6}$/.test(v.replace(/\s/g, '')) ? v.replace(/\s/g, '') : '';
    const mine = current[k].trim();
    const stillAuto = Boolean(mine) && mine === (lastAuto[k] ?? '').trim();
    if (v && (!mine || stillAuto)) {
      fields[k] = v;
      auto[k] = v;
    } else if (stillAuto) {
      auto[k] = mine;
    }
  }
  return { fields, auto };
}
