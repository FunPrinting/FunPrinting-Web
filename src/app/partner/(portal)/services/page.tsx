'use client';
import { PortalPageHeader } from '@/components/partner/portal/PartnerPortalShell';
import { PartnerServicesView } from '@/components/partner/portal/PartnerServicesView';

export default function PartnerServicesPage() {
  return (
    <div className="max-w-4xl">
      <PortalPageHeader title="Services & prices" description="Turn on what your shop offers and set what customers pay. Changes show on the order page straight away." />
      <PartnerServicesView />
    </div>
  );
}
