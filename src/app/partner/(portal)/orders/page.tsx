'use client';

import { usePartner } from '@/components/partner/portal/PartnerPortalContext';
import { PartnerOrdersView } from '@/components/partner/portal/PartnerOrdersView';
import { NotApprovedYet } from '@/components/partner/portal/NotApprovedYet';
import { PortalPageHeader } from '@/components/partner/portal/PartnerPortalShell';

export default function PartnerOrdersPage() {
  const { partner, orders, setOrders, loadOrders, loadingOrders } = usePartner();
  return (
    <>
      <PortalPageHeader title="Orders" description="Accept, print and hand over your orders." />
      {partner.isActive ? <PartnerOrdersView orders={orders} setOrders={setOrders} reload={loadOrders} loading={loadingOrders} /> : <NotApprovedYet what="Orders" />}
    </>
  );
}
