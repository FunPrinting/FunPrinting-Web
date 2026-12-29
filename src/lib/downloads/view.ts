import type { AppDownloads, DownloadFile, DownloadsCatalog, FileExt, Os } from './catalog';
import { recommendFile, type Device } from './device';
/**
 * Page-level choices for /download. Pure and client-safe.
 */
export type Audience = 'customer' | 'shop';
/** `?for=shop` (or a signed-in partner) opens the print shop app; everything else is customers. */
export function pickAudience(forParam: string | string[] | undefined | null, role?: string | null): Audience {
  const v = (Array.isArray(forParam) ? forParam[0] : forParam)?.trim().toLowerCase();
  if (v === 'shop' || v === 'shops' || v === 'partner') return 'shop';
  if (v === 'customer' || v === 'customers') return 'customer';
  return role === 'partner' ? 'shop' : 'customer';
}

/** The device cards in step 1, phones first (most visitors), then desktops. */
export const DEVICES: readonly Os[] = ['android', 'ios', 'windows', 'macos', 'linux'];

export const isPhoneOs = (os: Os | null) => os === 'android' || os === 'ios';

/**
 * The card that gets the "Recommended" badge: the visitor's own device, except an iPhone for
 * print shops (there is no iPhone shop app, so nothing is recommended).
 */
export function recommendedDevice(audience: Audience, os: Os | null): Os | null {
  if (audience === 'shop' && os === 'ios') return null;
  return os;
}

/** The release list behind a device card. Null for iOS (Home Screen app, or no shop app). */
export function appFor(catalog: DownloadsCatalog, audience: Audience, os: Os): AppDownloads | null {
  if (os === 'ios') return null;
  const apps = audience === 'shop' ? catalog.shop : catalog.customer;
  return os === 'android' ? apps.android : apps.desktop;
}

/** The installer type offered per platform; other types (e.g. the macOS .zip) are update payloads. */
const PREFERRED_EXT: Record<Os, FileExt | null> = { android: 'apk', ios: null, windows: 'exe', macos: 'dmg', linux: 'AppImage' };

export interface DeviceFiles {
  /** The big button: the best file for this device. */
  primary: DownloadFile | null;
  /** The outline button: the other CPU build (e.g. Intel .dmg next to Apple Silicon). */
  secondary: DownloadFile | null;
}

/**
 * Primary and secondary download for a chosen device card. `files` must be in catalog order
 * (Apple Silicon before Intel, x64 before Arm). The detected CPU only counts when the visitor
 * picked their own device.
 */
export function deviceFiles(files: readonly DownloadFile[], os: Os, detected: Device): DeviceFiles {
  const mine = files.filter((f) => f.os === os);
  const preferred = mine.filter((f) => f.ext === PREFERRED_EXT[os]);
  const candidates = preferred.length ? preferred : mine;
  if (!candidates.length) return { primary: null, secondary: null };
  const device: Device = { os, arch: detected.os === os ? detected.arch : null };
  const primary = recommendFile(candidates, device) ?? candidates[0];
  const secondary = candidates.find((f) => f !== primary && f.arch !== primary.arch) ?? null;
  return { primary, secondary };
}

/** The /download link for an audience, e.g. for the QR code. */
export function downloadPath(audience: Audience): string {
  return audience === 'shop' ? '/download?for=shop' : '/download';
}
