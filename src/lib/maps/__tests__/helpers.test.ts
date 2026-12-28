import { describe, expect, it } from 'vitest';
import {
  boundsOf,
  cameraFor,
  DEFAULT_DARK_STYLE_URL,
  DEFAULT_STYLE_URL,
  deliveryPointMarkerId,
  externalMapLinks,
  fromGeoJson,
  mergeFoundAddress,
  partnersToMarkers,
  priceColor,
  safePadding,
  shopMarkerId,
  styleUrlFor,
} from '@/lib/maps/helpers';

describe('styleUrlFor', () => {
  it('uses OpenFreeMap liberty / dark by default and https overrides only', () => {
    expect(styleUrlFor('light', {})).toBe(DEFAULT_STYLE_URL);
    expect(styleUrlFor('dark', {})).toBe(DEFAULT_DARK_STYLE_URL);
    expect(DEFAULT_STYLE_URL).toBe('https://tiles.openfreemap.org/styles/liberty');
    expect(styleUrlFor('light', { light: 'https://maps.example.org/style.json' })).toBe('https://maps.example.org/style.json');
    expect(styleUrlFor('dark', { dark: 'http://insecure.example.org/dark' })).toBe(DEFAULT_DARK_STYLE_URL);
  });
});

describe('fromGeoJson', () => {
  it('turns [lng, lat] into { lat, lng } and rejects unusable points', () => {
    expect(fromGeoJson([79.5, 29.2])).toEqual({ lat: 29.2, lng: 79.5 });
    expect(fromGeoJson([0, 0])).toBeNull();
    expect(fromGeoJson([200, 29])).toBeNull();
    expect(fromGeoJson(['x', 29])).toBeNull();
    expect(fromGeoJson(undefined)).toBeNull();
    expect(fromGeoJson([79.5])).toBeNull();
  });
});

describe('bounds and camera', () => {
  it('boundsOf returns [[west, south], [east, north]] over valid points only', () => {
    expect(boundsOf([{ lat: 29.2, lng: 79.5 }, { lat: 29.3, lng: 79.4 }, null, { lat: NaN, lng: 1 }])).toEqual([[79.4, 29.2], [79.5, 29.3]]);
    expect(boundsOf([])).toBeNull();
    expect(boundsOf([null, undefined])).toBeNull();
  });

  it('cameraFor centres on one point (or points on the same spot) and fits several', () => {
    expect(cameraFor([])).toBeNull();
    expect(cameraFor([{ lat: 29.2, lng: 79.5 }], 14)).toEqual({ kind: 'center', center: { lat: 29.2, lng: 79.5 }, zoom: 14 });
    expect(cameraFor([{ lat: 29.2, lng: 79.5 }, { lat: 29.2, lng: 79.5 }])).toMatchObject({ kind: 'center' });
    expect(cameraFor([{ lat: 29.2, lng: 79.5 }, { lat: 29.25, lng: 79.55 }])).toEqual({ kind: 'bounds', bounds: [[79.5, 29.2], [79.55, 29.25]] });
  });

  it('safePadding shrinks the padding on a small map', () => {
    expect(safePadding(56, 800, 500)).toEqual({ top: 56, bottom: 56, left: 56, right: 56 });
    const small = safePadding(56, 100, 80);
    expect(small.left + small.right).toBeLessThanOrEqual(80);
    expect(small.top + small.bottom).toBeLessThanOrEqual(64);
  });
});

describe('partnersToMarkers', () => {
  const partners = [
    {
      _id: 'shopA',
      businessName: 'Copy Corner',
      code: 'CC01',
      location: { coordinates: [79.5, 29.2] },
      address: { street: 'Station Road', city: 'Haldwani' },
      calculatedPrice: 6,
      deliveryPoints: [
        { name: 'Library gate', location: { coordinates: [79.51, 29.21] }, isActive: true },
        { name: 'Closed hostel', location: { coordinates: [79.52, 29.22] }, isActive: false },
        { name: 'No location', location: null, isActive: true },
      ],
    },
    { _id: 'shopB', businessName: 'Print Hub', location: { coordinates: [79.6, 29.3] }, calculatedPrice: 12 },
    { _id: 'shopC', businessName: 'Unplaced', location: { coordinates: [0, 0] }, calculatedPrice: 9 },
  ];

  it('maps shops and active delivery points with ids, labels and kinds', () => {
    const markers = partnersToMarkers(partners);
    expect(markers.map((m) => [m.id, m.kind])).toEqual([
      [shopMarkerId('shopA'), 'shop'],
      [deliveryPointMarkerId('shopA', 'Library gate'), 'deliveryPoint'],
      [shopMarkerId('shopB'), 'shop'],
    ]);
    expect(markers[0]).toMatchObject({ lat: 29.2, lng: 79.5, title: 'Copy Corner', subtitle: 'Station Road, Haldwani', code: 'CC01', priceLabel: '₹6', refId: 'shopA' });
    expect(markers[1]).toMatchObject({ title: 'Library gate', subtitle: 'Delivery point of Copy Corner', deliveryPoint: 'Library gate', refId: 'shopA' });
  });

  it('colours the cheapest green and the dearest red', () => {
    const markers = partnersToMarkers(partners);
    expect(markers[0].color).toBe('rgb(16, 185, 129)');
    expect(markers[2].color).toBe('rgb(239, 68, 68)');
    expect(priceColor(undefined, 1, 5)).toBe('#10b981');
    expect(priceColor(3, 3, 3)).toBe('#10b981');
  });

  it('has no price label when there is no price', () => {
    expect(partnersToMarkers([{ _id: 'x', businessName: 'X', location: { coordinates: [79.5, 29.2] } }])[0].priceLabel).toBeUndefined();
  });
});

describe('externalMapLinks', () => {
  it('builds Google, Apple and geo: links without an API key', () => {
    const l = externalMapLinks({ lat: 29.2183, lng: 79.513 }, 'Copy Corner');
    expect(l.google).toBe('https://www.google.com/maps/search/?api=1&query=29.218300,79.513000');
    expect(l.apple).toBe('https://maps.apple.com/?ll=29.218300,79.513000&q=Copy%20Corner');
    expect(l.geo).toBe('geo:29.218300,79.513000?q=29.218300,79.513000(Copy%20Corner)');
    expect(l.google).not.toMatch(/key=/);
  });
});

describe('mergeFoundAddress', () => {
  const empty = { street: '', city: '', state: '', zipCode: '' };
  const found = { street: 'Station Road', city: 'Haldwani', state: 'Uttarakhand', zipCode: '263139' };

  it('fills empty fields and remembers them as auto-filled', () => {
    expect(mergeFoundAddress(empty, found)).toEqual({ fields: found, auto: found });
  });

  it('never overwrites what the user typed, but replaces earlier auto-filled values', () => {
    const typed = { ...found, street: 'Shop 4, Main Market' };
    const next = mergeFoundAddress(typed, { street: 'Nainital Road', city: 'Kathgodam', state: 'Uttarakhand', zipCode: '263126' }, found);
    expect(next.fields).toEqual({ street: 'Shop 4, Main Market', city: 'Kathgodam', state: 'Uttarakhand', zipCode: '263126' });
    expect(next.auto).toEqual({ city: 'Kathgodam', state: 'Uttarakhand', zipCode: '263126' });
  });

  it('ignores PIN codes that are not 6 digits and keeps still-auto values', () => {
    const r = mergeFoundAddress(found, { zipCode: '2631' }, found);
    expect(r.fields.zipCode).toBe('263139');
    expect(r.auto).toEqual(found);
  });

  it('returns only address fields even when given a bigger form', () => {
    const r = mergeFoundAddress({ ...empty, businessName: 'X' } as typeof empty, found);
    expect(Object.keys(r.fields).sort()).toEqual(['city', 'state', 'street', 'zipCode']);
  });
});
