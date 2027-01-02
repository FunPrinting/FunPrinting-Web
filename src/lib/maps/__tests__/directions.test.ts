import { describe, expect, it } from 'vitest';
import {
  directionsUrl,
  hasDestination,
  platformFromUserAgent,
  RAPIDO_APP_STORE_URL,
  RAPIDO_WEB_URL,
  rapidoLink,
  shopAddressText,
} from '@/lib/maps/directions';

const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';

describe('shopAddressText', () => {
  it('joins the name and address', () => {
    expect(shopAddressText({ name: 'Campus Prints', address: 'MG Road, Bengaluru' })).toBe('Campus Prints, MG Road, Bengaluru');
  });
  it('uses whichever part exists and collapses whitespace', () => {
    expect(shopAddressText({ name: '  Campus  Prints ' })).toBe('Campus Prints');
    expect(shopAddressText({ address: 'MG Road,\n Bengaluru' })).toBe('MG Road, Bengaluru');
    expect(shopAddressText({})).toBe('');
  });
  it('does not repeat a name the address already starts with', () => {
    expect(shopAddressText({ name: 'Campus Prints', address: 'Campus Prints, MG Road' })).toBe('Campus Prints, MG Road');
  });
});

describe('directionsUrl', () => {
  it('uses the coordinates with driving directions', () => {
    expect(directionsUrl({ name: 'Shop', address: 'MG Road', point: { lat: 12.9716, lng: 77.5946 } })).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=12.971600,77.594600&travelmode=driving'
    );
  });
  it('falls back to the encoded name + address without usable coordinates', () => {
    const url = 'https://www.google.com/maps/dir/?api=1&destination=Campus%20Prints%2C%20MG%20Road%20%26%20Co%2C%20Bengaluru&travelmode=driving';
    expect(directionsUrl({ name: 'Campus Prints', address: 'MG Road & Co, Bengaluru' })).toBe(url);
    // [0, 0] is an unset GeoJSON point
    expect(directionsUrl({ name: 'Campus Prints', address: 'MG Road & Co, Bengaluru', point: { lat: 0, lng: 0 } })).toBe(url);
  });
  it('is null with neither coordinates nor an address', () => {
    expect(directionsUrl({ name: 'Campus Prints' })).toBeNull();
    expect(directionsUrl({ name: 'Campus Prints', address: '  ', point: { lat: Number.NaN, lng: 1 } })).toBeNull();
  });
});

describe('hasDestination', () => {
  it('needs coordinates or an address', () => {
    expect(hasDestination({ point: { lat: 12.9, lng: 77.5 } })).toBe(true);
    expect(hasDestination({ address: 'MG Road' })).toBe(true);
    expect(hasDestination({ name: 'Campus Prints', point: { lat: 0, lng: 0 } })).toBe(false);
  });
});

describe('rapidoLink', () => {
  it('opens the Android app with a Play Store fallback', () => {
    expect(rapidoLink('android')).toBe(
      'intent://#Intent;package=com.rapido.passenger;S.browser_fallback_url=https%3A%2F%2Fplay.google.com%2Fstore%2Fapps%2Fdetails%3Fid%3Dcom.rapido.passenger;end'
    );
  });
  it('links the App Store on iOS and the website elsewhere', () => {
    expect(rapidoLink('ios')).toBe(RAPIDO_APP_STORE_URL);
    expect(rapidoLink('other')).toBe(RAPIDO_WEB_URL);
  });
});

describe('platformFromUserAgent', () => {
  it('detects Android, iOS and the rest', () => {
    expect(platformFromUserAgent(ANDROID_UA)).toBe('android');
    expect(platformFromUserAgent(IPHONE_UA)).toBe('ios');
    expect(platformFromUserAgent(MAC_UA)).toBe('other');
    expect(platformFromUserAgent(undefined)).toBe('other');
  });
  it('treats a touch Mac (iPadOS) as iOS', () => {
    expect(platformFromUserAgent(MAC_UA, 5)).toBe('ios');
  });
});
