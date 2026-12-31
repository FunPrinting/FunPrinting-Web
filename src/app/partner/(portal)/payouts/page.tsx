'use client';

import { PartnerPayoutsCard } from '@/components/partner/PartnerPayoutsCard';
import { usePartner } from '@/components/partner/portal/PartnerPortalContext';
import { PortalPageHeader } from '@/components/partner/portal/PartnerPortalShell';

export default function PartnerPayoutsPage() {
  const { isOwner } = usePartner();
  return (
    <>
      <PortalPageHeader title="Payouts" description="Where your share of each order is paid." />
      <div className="max-w-3xl"><PartnerPayoutsCard readOnly={!isOwner} /></div>
    </>
  );
}
