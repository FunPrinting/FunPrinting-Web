import { describe, expect, it } from 'vitest';
import { isPartnerPortalPath, PARTNER_PORTAL_NAV } from '@/lib/partnerPortal';

describe('isPartnerPortalPath', () => {
  it('matches every portal page and the app sign-in page', () => {
    for (const { href } of PARTNER_PORTAL_NAV) expect(isPartnerPortalPath(href)).toBe(true);
    expect(isPartnerPortalPath('/partner/desktop-auth')).toBe(true);
    expect(isPartnerPortalPath('/partner/orders/abc')).toBe(true);
  });
  it('lists Services between Shop and Payouts', () => {
    expect(PARTNER_PORTAL_NAV.map((l) => l.label)).toEqual(['Overview', 'Orders', 'Messages', 'Shop', 'Services', 'Payouts', 'Settings', 'Apps']);
    expect(isPartnerPortalPath('/partner/services')).toBe(true);
  });

  it('keeps the customer chrome on the public partner page and other routes', () => {
    expect(isPartnerPortalPath('/partner')).toBe(false);
    expect(isPartnerPortalPath('/partnership')).toBe(false);
    expect(isPartnerPortalPath('/partner/ordersx')).toBe(false);
    expect(isPartnerPortalPath('/messages')).toBe(false);
    expect(isPartnerPortalPath('/')).toBe(false);
    expect(isPartnerPortalPath(null)).toBe(false);
  });
});
