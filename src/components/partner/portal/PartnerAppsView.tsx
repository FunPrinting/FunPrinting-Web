'use client';

import { useEffect, useState } from 'react';
import { Download, Laptop, Smartphone, Wallet } from 'lucide-react';
import PartnerDevices from '@/components/partner/PartnerDevices';
import { PARTNER_APP_RELEASES as RELEASES } from '@/lib/partnerApps';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import type { Partner } from './shared';

export function PartnerAppsView({ partner }: { partner: Partner }) {
  const [os, setOs] = useState<'windows' | 'mac' | 'other'>('windows');
  useEffect(() => {
    const ua = navigator.userAgent.toLowerCase();
    setOs(/mac/.test(ua) && !/iphone|ipad/.test(ua) ? 'mac' : /win/.test(ua) ? 'windows' : 'other');
  }, []);
  const desktop = os === 'mac' ? { href: RELEASES.mac, label: 'Download for macOS' } : os === 'windows' ? { href: RELEASES.windows, label: 'Download for Windows' } : { href: RELEASES.desktopAll, label: 'All downloads' };

  return (
    <div className="space-y-6">
      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <Laptop className="size-6 text-primary" aria-hidden />
            <CardTitle className="pt-2">Desktop app</CardTitle>
            <CardDescription>Install it on the computer connected to your printer. Paid orders print automatically, one at a time.</CardDescription>
          </CardHeader>
          <CardFooter className="flex flex-wrap gap-2">
            <Button asChild><a href={desktop.href}><Download />{desktop.label}</a></Button>
            <Button variant="ghost" asChild><a href={RELEASES.desktopAll} target="_blank" rel="noopener noreferrer">Other systems</a></Button>
          </CardFooter>
        </Card>
        <Card>
          <CardHeader>
            <Smartphone className="size-6 text-primary" aria-hidden />
            <CardTitle className="pt-2">Android app</CardTitle>
            <CardDescription>Accept orders and update their status from your phone. It can also print to a Wi-Fi printer.</CardDescription>
          </CardHeader>
          <CardFooter>
            <Button variant="outline" asChild><a href={RELEASES.android}><Download />Download .apk</a></Button>
          </CardFooter>
        </Card>
      </div>
      <Alert>
        <Wallet />
        <AlertTitle>Signing in to the apps</AlertTitle>
        <AlertDescription>Open the app and choose “Sign in”. Your browser opens; sign in with the Google account of this shop ({partner.businessName}). No ID or password to type.</AlertDescription>
      </Alert>
      {partner.isActive ? <PartnerDevices /> : null}
    </div>
  );
}
