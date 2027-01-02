/**
 * "Get there" links for the pickup shop: Google Maps directions and a Rapido ride.
 *
 * Pure (no DOM), so the order pages, the emails and the tests share it.
 *
 * Rapido publishes no deep link that sets the drop location, so the Rapido button copies the shop's
 * name and address for the customer to paste as the drop, then opens the app: an Android intent
 * (Play Store when the app is missing), the App Store listing on iOS, the website elsewhere.
 */
import { isValidLatLng, type LatLng } from './helpers';

export type Platform = 'android' | 'ios' | 'other';

export const RAPIDO_ANDROID_PACKAGE = 'com.rapido.passenger';
export const RAPIDO_PLAY_STORE_URL = `https://play.google.com/store/apps/details?id=${RAPIDO_ANDROID_PACKAGE}`;
export const RAPIDO_APP_STORE_URL = 'https://apps.apple.com/in/app/rapido-bike-taxi-auto-cabs/id1198464606';
export const RAPIDO_WEB_URL = 'https://www.rapido.bike/';

export interface Destination {
  name?: string | null;
  address?: string | null;
  point?: Partial<LatLng> | null;
}

const clean = (s?: string | null) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');

/** "Shop name, address" (either part may be missing), for the clipboard and address-only directions. */
export function shopAddressText(dest: Destination): string {
  const name = clean(dest.name);
  const address = clean(dest.address);
  if (!address) return name;
  if (!name || address.toLowerCase().startsWith(name.toLowerCase())) return address;
  return `${name}, ${address}`;
}

/** The shop has something a maps or ride app can use: coordinates or an address. */
export const hasDestination = (dest: Destination): boolean => isValidLatLng(dest.point) || Boolean(clean(dest.address));

/**
 * Google Maps driving directions to the shop: coordinates when known, else the name + address text.
 * Null when there is neither.
 */
export function directionsUrl(dest: Destination): string | null {
  let destination: string;
  if (isValidLatLng(dest.point)) destination = `${dest.point.lat.toFixed(6)},${dest.point.lng.toFixed(6)}`;
  else if (clean(dest.address)) destination = encodeURIComponent(shopAddressText(dest));
  else return null;
  return `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=driving`;
}

/** The Rapido link for a platform. */
export function rapidoLink(platform: Platform): string {
  if (platform === 'android') {
    return `intent://#Intent;package=${RAPIDO_ANDROID_PACKAGE};S.browser_fallback_url=${encodeURIComponent(RAPIDO_PLAY_STORE_URL)};end`;
  }
  if (platform === 'ios') return RAPIDO_APP_STORE_URL;
  return RAPIDO_WEB_URL;
}

/** Platform from a user agent string (iPadOS 13+ reports as a Mac with touch, pass `maxTouchPoints`). */
export function platformFromUserAgent(ua: string | null | undefined, maxTouchPoints = 0): Platform {
  const s = ua || '';
  if (/android/i.test(s)) return 'android';
  if (/iphone|ipad|ipod/i.test(s) || (/macintosh/i.test(s) && maxTouchPoints > 1)) return 'ios';
  return 'other';
}
