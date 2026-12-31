'use client';

import { PartnerChatDashboard } from '@/components/partner/PartnerChatDashboard';
import { usePartner } from '@/components/partner/portal/PartnerPortalContext';
import { NotApprovedYet } from '@/components/partner/portal/NotApprovedYet';
import { PortalPageHeader } from '@/components/partner/portal/PartnerPortalShell';

export default function PartnerMessagesPage() {
  const { partner } = usePartner();
  return (
    <>
      <PortalPageHeader title="Messages" description="Chat with customers about their orders." />
      {partner.isActive ? <PartnerChatDashboard deliveryPoints={partner.deliveryPoints || []} /> : <NotApprovedYet what="Messages" />}
    </>
  );
}
