'use client';

import { usePartner } from '@/components/partner/portal/PartnerPortalContext';
import { PartnerAppsView } from '@/components/partner/portal/PartnerAppsView';
import { PortalPageHeader } from '@/components/partner/portal/PartnerPortalShell';

export default function PartnerAppsPage() {
  const { partner } = usePartner();
  return (
    <>
      <PortalPageHeader title="Apps & devices" description="Print and manage orders from your computer or phone." />
      <PartnerAppsView partner={partner} />
    </>
  );
}
