import type { Metadata } from 'next';
import { PartnerPortalShell } from '@/components/partner/portal/PartnerPortalShell';

export const metadata: Metadata = {
  title: 'FunPrinting Partner',
  robots: { index: false, follow: false },
};

/**
 * Signed-in partner portal (/partner/dashboard, /orders, /messages, /shop, /services, /payouts, /settings,
 * /apps). Own navbar and shared profile state; ConditionalLayout hides the customer chrome on
 * these paths (src/lib/partnerPortal.ts).
 */
export default function PartnerPortalLayout({ children }: { children: React.ReactNode }) {
  return <PartnerPortalShell>{children}</PartnerPortalShell>;
}
