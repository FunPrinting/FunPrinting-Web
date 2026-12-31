'use client';

import { PartnerDangerZone } from '@/components/partner/PartnerDangerZone';
import { PartnerTeamCard } from '@/components/partner/PartnerTeamCard';
import { PartnerShopNameCard } from '@/components/partner/portal/PartnerShopNameCard';
import { PortalPageHeader } from '@/components/partner/portal/PartnerPortalShell';

export default function PartnerSettingsPage() {
  return (
    <div className="max-w-3xl">
      <PortalPageHeader title="Settings" description="Shop name and the people who can sign in to this shop." />
      <div className="space-y-6">
        <PartnerShopNameCard />
        <PartnerTeamCard />
        {/* Danger zone: delete shop / account (src/components/partner/PartnerDangerZone.tsx) */}
        <PartnerDangerZone />
      </div>
    </div>
  );
}
