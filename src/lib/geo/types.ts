/** API contract of GET /api/geo/geocode and /api/geo/reverse-geocode (also used by the apps). */
export interface GeoAddress {
  street: string;
  city: string;
  state: string;
  zipCode: string;
}

export interface GeoResult {
  label: string;
  lat: number;
  lng: number;
  address: GeoAddress;
}

export type GeocodeResponse = { success: true; results: GeoResult[] } | { success: false; error: string };
export type ReverseGeocodeResponse = { success: true; result: GeoResult | null } | { success: false; error: string };
