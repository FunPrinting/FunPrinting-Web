'use client';

import { usePartner } from '@/components/partner/portal/PartnerPortalContext';
import { PartnerShopView } from '@/components/partner/portal/PartnerShopView';
import { PortalPageHeader } from '@/components/partner/portal/PartnerPortalShell';

export default function PartnerShopPage() {
  const { partner, setPartner } = usePartner();
  return (
    <>
      <PortalPageHeader title="Shop" description="Shops, delivery, Cash on Pickup, assistant, time slots and contact numbers." />
      <PartnerShopView partner={partner} setPartner={setPartner} />
    </>
  );
}
