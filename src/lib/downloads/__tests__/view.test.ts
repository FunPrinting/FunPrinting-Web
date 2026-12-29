import { describe, expect, it } from 'vitest';
import type { AppDownloads, DownloadsCatalog } from '../catalog';
import { catalogIsEmpty, downloadPath, pickAudience, productOrder } from '../view';

describe('pickAudience', () => {
  it('opens print shops for ?for=shop', () => {
    expect(pickAudience('shop')).toBe('shop');
    expect(pickAudience(' Shop ')).toBe('shop');
    expect(pickAudience(['shop', 'customer'])).toBe('shop');
  });

  it('opens print shops for a signed-in partner unless the link says customers', () => {
    expect(pickAudience(undefined, 'partner')).toBe('shop');
    expect(pickAudience('customer', 'partner')).toBe('customer');
  });

  it('defaults to customers', () => {
    expect(pickAudience(undefined)).toBe('customer');
    expect(pickAudience('', 'customer')).toBe('customer');
    expect(pickAudience('<script>', 'admin')).toBe('customer');
  });
});

describe('productOrder', () => {
  it("puts the visitor's device first", () => {
    expect(productOrder('customer', 'android')[0]).toBe('android');
    expect(productOrder('customer', 'ios')[0]).toBe('ios');
    expect(productOrder('customer', 'macos')[0]).toBe('desktop');
    expect(productOrder('shop', 'android')[0]).toBe('android');
    expect(productOrder('shop', 'windows')[0]).toBe('desktop');
  });

  it('never offers an iPhone app to print shops', () => {
    expect(productOrder('shop', 'ios')).toEqual(['desktop', 'android']);
    expect(productOrder('shop', null)).not.toContain('ios');
  });

  it('lists every customer option once', () => {
    for (const os of ['android', 'ios', 'windows', 'macos', 'linux', null] as const) {
      expect([...productOrder('customer', os)].sort()).toEqual(['android', 'desktop', 'ios']);
    }
  });
});

describe('catalogIsEmpty', () => {
  const none: AppDownloads = { status: 'unavailable', files: [], releasesUrl: 'https://github.com/x/y/releases' };
  const one: AppDownloads = {
    status: 'ok',
    releasesUrl: 'https://github.com/x/y/releases',
    files: [{ name: 'FunPrinting.apk', url: 'https://github.com/x/y/releases/download/v1/FunPrinting.apk', sizeBytes: 1, os: 'android', arch: null, ext: 'apk', version: 'v1', publishedAt: null }],
  };
  const catalog = (shopDesktop: AppDownloads): DownloadsCatalog => ({
    customer: { android: none, desktop: none },
    shop: { android: none, desktop: shopDesktop },
  });

  it('is empty only when no app has a file', () => {
    expect(catalogIsEmpty(catalog(none))).toBe(true);
    expect(catalogIsEmpty(catalog(one))).toBe(false);
  });
});

describe('downloadPath', () => {
  it('links each audience', () => {
    expect(downloadPath('customer')).toBe('/download');
    expect(downloadPath('shop')).toBe('/download?for=shop');
  });
});
