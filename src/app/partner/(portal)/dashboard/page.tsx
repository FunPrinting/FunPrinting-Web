'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowRight, Camera, Clock, Wallet, X } from 'lucide-react';
import { resolveServicesOffered } from '@/lib/catalog';
import { usePartner } from '@/components/partner/portal/PartnerPortalContext';
import { PortalPageHeader } from '@/components/partner/portal/PartnerPortalShell';
import { payoutMissing, rupees } from '@/components/partner/portal/shared';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

/** Overview: earnings, new-order mode and anything that needs the shop's attention. */
export default function PartnerOverviewPage() {
  const { partner, financials, pendingCount, toggle, isOwner } = usePartner();
  const photo = resolveServicesOffered(partner.servicesOffered, partner.supportedPrinters).photo;
  const [photoTipHidden, setPhotoTipHidden] = useState(true);
  useEffect(() => setPhotoTipHidden(localStorage.getItem('fp.partner.photoTip') === 'hidden'), []);
  const showPhotoTip = !photoTipHidden && !photo.passport && !photo.idCard && !photo.miniPrints;
  return (
    <div className="space-y-6">
      <PortalPageHeader
        title={partner.businessName}
        description={[partner.address?.city, partner.address?.state].filter(Boolean).join(', ') || 'Overview'}
      />

      {!partner.isActive ? (
        <Alert className="border-warning/30 bg-warning/5">
          <Clock className="text-warning" />
          <AlertTitle>Your application is under review</AlertTitle>
          <AlertDescription>We check your shop details and payout account, then email you. Meanwhile you can install the Partner app.</AlertDescription>
        </Alert>
      ) : null}

      {payoutMissing(partner) ? (
        <Alert className="border-primary/30 bg-primary/5">
          <Wallet className="text-primary" />
          <AlertTitle>Add a payout account</AlertTitle>
          <AlertDescription>
            <p>Customers pay online, so you need a UPI ID or bank account for your share before you can take orders.{isOwner ? '' : ' Ask the shop owner to add one.'}</p>
            <Button size="sm" variant="outline" className="mt-2" asChild><Link href="/partner/payouts">Go to Payouts<ArrowRight /></Link></Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {showPhotoTip ? (
        <Alert>
          <Camera />
          <AlertTitle>Offer passport photos and ID card copies</AlertTitle>
          <AlertDescription>
            <p>Customers can order photo prints from your shop once you switch them on and set a price per sheet.</p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="outline" asChild><Link href="/partner/services">Open Services<ArrowRight /></Link></Button>
              <Button size="sm" variant="ghost" onClick={() => { localStorage.setItem('fp.partner.photoTip', 'hidden'); setPhotoTipHidden(true); }}><X />Not now</Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}
      {pendingCount ? (
        <Card className="flex-row flex-wrap items-center justify-between gap-3 border-warning/40 px-5 py-4">
          <p className="flex items-center gap-2 font-medium"><Clock className="size-4 text-warning" aria-hidden />{pendingCount} order{pendingCount === 1 ? '' : 's'} waiting for your OK</p>
          <Button size="sm" asChild><Link href="/partner/orders">Review orders<ArrowRight /></Link></Button>
        </Card>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-3">
        {[
          { label: 'Today', value: rupees(financials?.todayEarnings ?? 0) },
          { label: 'All time (your 90%)', value: rupees(financials?.totalEarnings ?? partner.earnings?.totalRevenue ?? 0) },
          { label: 'Completed orders', value: String(financials?.completedOrdersCount ?? 0) },
        ].map((s) => (
          <Card key={s.label} className="gap-1 px-5 py-4">
            <p className="text-sm text-muted-foreground">{s.label}</p>
            <p className="text-2xl font-semibold tabular-nums">{s.value}</p>
          </Card>
        ))}
      </div>

      <Card className="flex-row flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div className="max-w-xl">
          <p className="font-medium">New orders</p>
          <p className="text-sm text-muted-foreground">
            {partner.acceptanceMode === 'manual' ? 'You accept each paid order before it prints.' : 'Paid orders go straight to your print queue.'}
          </p>
        </div>
        <Tabs value={partner.acceptanceMode === 'manual' ? 'manual' : 'auto'} onValueChange={(v) => toggle('acceptanceMode', v)}>
          <TabsList aria-label="New orders">
            <TabsTrigger value="auto">Print automatically</TabsTrigger>
            <TabsTrigger value="manual">I accept first</TabsTrigger>
          </TabsList>
        </Tabs>
      </Card>
    </div>
  );
}
