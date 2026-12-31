'use client';

import { PartnerDangerZone } from '@/components/partner/PartnerDangerZone';
import { PartnerTeamCard } from '@/components/partner/PartnerTeamCard';
import { PartnerShopNameCard } from '@/components/partner/portal/PartnerShopNameCard';
import { PortalPageHeader } from '@/components/partner/portal/PartnerPortalShell';
import { usePartnerPortal } from '@/components/partner/portal/PartnerPortalContext';

export default function PartnerSettingsPage() {
  const { partner, role } = usePartnerPortal();
  return (
    <div className="max-w-3xl">
      <PortalPageHeader title="Settings" description="Shop name, the people who can sign in to this shop, and deleting the shop or your account." />
      <div className="space-y-6">
        <PartnerShopNameCard />
        <PartnerTeamCard />
        {/* Danger zone: delete shop / account (src/components/partner/PartnerDangerZone.tsx) */}
        <PartnerDangerZone shopName={partner?.businessName ?? ''} role={role} />
      </div>
    </div>
  );
}
