'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PartnerPortalProvider, usePartnerPortal } from './PartnerPortalContext';
import { PartnerAccountMenu, PartnerBrand, PartnerPortalNav } from './PartnerPortalNav';
import { PartnerOnboarding } from './PartnerOnboarding';
import { PartnerInvitations } from '@/components/partner/PartnerInvitations';

function Loading() {
  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      <Skeleton className="h-8 w-64" />
      <div className="grid gap-4 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24" />)}</div>
      <Skeleton className="h-80" />
    </div>
  );
}

function Gate({ children }: { children: React.ReactNode }) {
  const { status, data: session } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const { partner, setPartner } = usePartnerPortal();

  useEffect(() => {
    if (status === 'unauthenticated') router.push(`/auth/signin?callbackUrl=${encodeURIComponent(pathname || '/partner/dashboard')}`);
  }, [status, router, pathname]);

  if (status !== 'authenticated' || partner === undefined) {
    return (
      <>
        <header className="sticky top-0 z-40 border-b bg-background">
          <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4 sm:px-6"><PartnerBrand /></div>
        </header>
        <Loading />
      </>
    );
  }

  if (!partner?.businessName) {
    // Signed in, no shop yet: the "Become a partner" application
    return (
      <>
        <header className="sticky top-0 z-40 border-b bg-background">
          <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4 sm:px-6">
            <PartnerBrand />
            <div className="ml-auto flex items-center gap-1">
              <Button variant="ghost" size="sm" asChild><Link href="/"><ExternalLink />Customer site</Link></Button>
              <PartnerAccountMenu />
            </div>
          </div>
        </header>
        <main id="main" className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
          <div>
            <h1 className="text-3xl font-semibold">Become a FunPrinting partner</h1>
            <p className="mt-1 text-muted-foreground">Get print orders from students near your shop.</p>
          </div>
          {/* Invited to a shop's team: accept instead of registering (docs/PARTNER_TEAM.md) */}
          <PartnerInvitations onJoined={() => window.location.assign('/partner/dashboard')} />
          <PartnerOnboarding onDone={setPartner} defaultOwnerName={session?.user?.name || ''} />
        </main>
      </>
    );
  }

  return (
    <>
      <PartnerPortalNav />
      <main id="main" className="mx-auto max-w-7xl px-4 pt-6 pb-24 sm:px-6 md:pb-10">{children}</main>
    </>
  );
}

/** Chrome and shared state of the signed-in partner pages; the customer navbar and footer are off here (ConditionalLayout). */
export function PartnerPortalShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-muted/30">
      <PartnerPortalProvider>
        <Gate>{children}</Gate>
      </PartnerPortalProvider>
    </div>
  );
}

/** Page title row used by every portal page. */
export function PortalPageHeader({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description ? <p className="mt-0.5 text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions}
    </div>
  );
}
