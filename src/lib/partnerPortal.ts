/**
 * Partner portal routes (src/app/partner/(portal)). These pages, and the app sign-in page
 * /partner/desktop-auth, render without the customer navbar and footer. The public
 * /partner page (apply / marketing) keeps the customer site chrome.
 */
export const PARTNER_PORTAL_NAV = [
  { href: '/partner/dashboard', label: 'Overview' },
  { href: '/partner/orders', label: 'Orders' },
  { href: '/partner/messages', label: 'Messages' },
  { href: '/partner/shop', label: 'Shop' },
  { href: '/partner/services', label: 'Services' },
  { href: '/partner/payouts', label: 'Payouts' },
  { href: '/partner/settings', label: 'Settings' },
  { href: '/partner/apps', label: 'Apps' },
] as const;

export type PartnerPortalHref = (typeof PARTNER_PORTAL_NAV)[number]['href'];

const OWN_CHROME = [...PARTNER_PORTAL_NAV.map((l) => l.href), '/partner/desktop-auth'];

/** True when the path is a partner portal page that brings its own chrome. */
export function isPartnerPortalPath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return OWN_CHROME.some((href) => pathname === href || pathname.startsWith(`${href}/`));
}
