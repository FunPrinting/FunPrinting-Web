/**
 * Public links to shops. The only place the web address in QR posters is configured.
 *
 * NEXT_PUBLIC_SHOP_LINK_BASE: the site the posters point at. It must be the domain that
 * serves /.well-known/assetlinks.json and /.well-known/apple-app-site-association, so
 * the customer app opens the link when it is installed (App Links / Universal Links).
 * Changing it does not change posters already printed.
 */
export const DEFAULT_SHOP_LINK_BASE = 'https://funprintingstore.vercel.app';

export function shopLinkBase(): string {
  return (process.env.NEXT_PUBLIC_SHOP_LINK_BASE || DEFAULT_SHOP_LINK_BASE).trim().replace(/\/+$/, '');
}

/** https://<web>/s/<code>: what the shop's QR code encodes. */
export function shopUrl(code: string): string {
  return `${shopLinkBase()}/s/${encodeURIComponent(code)}`;
}
