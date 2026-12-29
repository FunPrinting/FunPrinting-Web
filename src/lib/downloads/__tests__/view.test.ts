import { describe, expect, it } from 'vitest';
import type { AppDownloads, Arch, DownloadFile, DownloadsCatalog, FileExt, Os } from '../catalog';
import { DEVICES, appFor, deviceFiles, downloadPath, pickAudience, recommendedDevice } from '../view';

const file = (os: Os, arch: Arch | null, ext: FileExt, name = `${os}-${arch ?? 'any'}.${ext}`): DownloadFile => ({
  name,
  url: `https://github.com/x/y/releases/download/v1/${name}`,
  sizeBytes: 1,
  os,
  arch,
  ext,
  version: 'v1',
  publishedAt: null,
});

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

describe('DEVICES', () => {
  it('lists every device once, phones first', () => {
    expect(DEVICES).toEqual(['android', 'ios', 'windows', 'macos', 'linux']);
  });
});

describe('recommendedDevice', () => {
  it("recommends the visitor's device", () => {
    for (const os of DEVICES) expect(recommendedDevice('customer', os)).toBe(os);
    expect(recommendedDevice('shop', 'macos')).toBe('macos');
    expect(recommendedDevice('customer', null)).toBeNull();
  });
  it('recommends nothing to a print shop on an iPhone (no iPhone shop app)', () => {
    expect(recommendedDevice('shop', 'ios')).toBeNull();
  });
});

describe('appFor', () => {
  const app = (name: string): AppDownloads => ({ status: 'empty', files: [], releasesUrl: `https://github.com/x/${name}/releases` });
  const catalog: DownloadsCatalog = {
    customer: { android: app('ca'), desktop: app('cd') },
    shop: { android: app('sa'), desktop: app('sd') },
  };
  it('maps each device and audience to its app', () => {
    expect(appFor(catalog, 'customer', 'android')).toBe(catalog.customer.android);
    expect(appFor(catalog, 'customer', 'linux')).toBe(catalog.customer.desktop);
    expect(appFor(catalog, 'shop', 'android')).toBe(catalog.shop.android);
    for (const os of ['windows', 'macos', 'linux'] as const) expect(appFor(catalog, 'shop', os)).toBe(catalog.shop.desktop);
  });
  it('has no file list for iOS', () => {
    expect(appFor(catalog, 'customer', 'ios')).toBeNull();
    expect(appFor(catalog, 'shop', 'ios')).toBeNull();
  });
});

describe('deviceFiles', () => {
  const desktop = [
    file('windows', 'x64', 'exe'),
    file('windows', 'arm64', 'exe'),
    file('macos', 'arm64', 'dmg'),
    file('macos', 'arm64', 'zip'),
    file('macos', 'x64', 'dmg'),
    file('macos', 'x64', 'zip'),
    file('linux', 'x64', 'AppImage'),
  ];
  const unknown = { os: null, arch: null };

  it('offers Apple Silicon first and Intel second on a Mac of unknown chip, .dmg only', () => {
    const r = deviceFiles(desktop, 'macos', { os: 'macos', arch: null });
    expect(r.primary?.name).toBe('macos-arm64.dmg');
    expect(r.secondary?.name).toBe('macos-x64.dmg');
  });
  it('puts the detected chip first', () => {
    const r = deviceFiles(desktop, 'macos', { os: 'macos', arch: 'x64' });
    expect(r.primary?.name).toBe('macos-x64.dmg');
    expect(r.secondary?.name).toBe('macos-arm64.dmg');
    expect(deviceFiles(desktop, 'windows', { os: 'windows', arch: 'arm64' }).primary?.name).toBe('windows-arm64.exe');
  });
  it('ignores the detected chip when another device is picked', () => {
    expect(deviceFiles(desktop, 'windows', { os: 'macos', arch: 'arm64' }).primary?.name).toBe('windows-x64.exe');
  });
  it('has no secondary when there is one build', () => {
    expect(deviceFiles(desktop, 'linux', unknown)).toEqual({ primary: desktop[6], secondary: null });
    const apk = [file('android', null, 'apk', 'FunPrintingPartner.apk')];
    expect(deviceFiles(apk, 'android', unknown)).toEqual({ primary: apk[0], secondary: null });
  });
  it('falls back to other file types when the installer type is missing', () => {
    const zips = [file('macos', 'arm64', 'zip'), file('macos', 'x64', 'zip')];
    expect(deviceFiles(zips, 'macos', unknown).primary?.name).toBe('macos-arm64.zip');
  });
  it('is empty when nothing is published for the device', () => {
    expect(deviceFiles([], 'windows', unknown)).toEqual({ primary: null, secondary: null });
    expect(deviceFiles(desktop, 'android', unknown)).toEqual({ primary: null, secondary: null });
  });
});

describe('downloadPath', () => {
  it('links each audience', () => {
    expect(downloadPath('customer')).toBe('/download');
    expect(downloadPath('shop')).toBe('/download?for=shop');
  });
});
