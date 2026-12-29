import type { DownloadsCatalog, Os } from './catalog';

/**
 * Page-level choices for /download. Pure and client-safe.
 */

export type Audience = 'customer' | 'shop';

/** `?for=shop` (or a signed-in partner) opens the print shop section; everything else is customers. */
export function pickAudience(forParam: string | string[] | undefined | null, role?: string | null): Audience {
  const v = (Array.isArray(forParam) ? forParam[0] : forParam)?.trim().toLowerCase();
  if (v === 'shop' || v === 'shops' || v === 'partner') return 'shop';
  if (v === 'customer' || v === 'customers') return 'customer';
  return role === 'partner' ? 'shop' : 'customer';
}

/** One card on the page: the Android APK, the desktop app, or the iPhone home screen app. */
export type Product = 'android' | 'desktop' | 'ios';

const isDesktopOs = (os: Os | null) => os === 'windows' || os === 'macos' || os === 'linux';

/** Cards in display order, the visitor's device first. Print shops have no iPhone app. */
export function productOrder(audience: Audience, os: Os | null): Product[] {
  if (audience === 'shop') return os === 'android' ? ['android', 'desktop'] : ['desktop', 'android'];
  if (os === 'ios') return ['ios', 'android', 'desktop'];
  if (isDesktopOs(os)) return ['desktop', 'android', 'ios'];
  return ['android', 'ios', 'desktop'];
}

/** True when nothing at all can be downloaded (GitHub down, or nothing published yet). */
export function catalogIsEmpty(c: DownloadsCatalog): boolean {
  return [c.customer.android, c.customer.desktop, c.shop.android, c.shop.desktop].every((a) => a.files.length === 0);
}

/** The /download link for an audience, e.g. for the QR code. */
export function downloadPath(audience: Audience): string {
  return audience === 'shop' ? '/download?for=shop' : '/download';
}
