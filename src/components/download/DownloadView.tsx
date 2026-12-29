'use client';

import { useEffect, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Info,
  Laptop,
  Printer,
  QrCode,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Store,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { IosInstallSteps } from '@/components/InstallAppModal';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { usePwaInstall } from '@/hooks/usePwaInstall';
import { cn } from '@/lib/utils';
import {
  fileLabel,
  formatBytes,
  formatReleaseDate,
  type AppDownloads,
  type DownloadFile,
  type DownloadsCatalog,
  type Os,
} from '@/lib/downloads/catalog';
import { detectDevice, readDeviceSignals, recommendFile, type Device } from '@/lib/downloads/device';
import { catalogIsEmpty, downloadPath, pickAudience, productOrder, type Audience, type Product } from '@/lib/downloads/view';

const isPhone = (os: Os | null) => os === 'android' || os === 'ios';

/** Short install notes, shown under the card for each platform it offers. */
function installNote(os: Os, appName: string): string | null {
  switch (os) {
    case 'android':
      return 'Open the downloaded APK. If Android asks, allow installs from this source (your browser or Files app), then tap Install.';
    case 'windows':
      return 'If Windows SmartScreen says it protected your PC, click More info, then Run anyway.';
    case 'macos':
      return `Open the .dmg and drag ${appName} to Applications. The first time, right-click the app and choose Open, or allow it in System Settings → Privacy & Security.`;
    case 'linux':
      return 'Make the AppImage executable (Properties → Allow executing, or chmod +x), then open it.';
    default:
      return null;
  }
}

const NOTE_LABEL: Partial<Record<Os, string>> = { android: 'Android', windows: 'Windows', macos: 'macOS', linux: 'Linux' };

function fileMeta(f: DownloadFile): string {
  return [f.version, formatReleaseDate(f.publishedAt), formatBytes(f.sizeBytes)].filter(Boolean).join(' · ');
}

function FileButton({ file, primary }: { file: DownloadFile; primary: boolean }) {
  return (
    <div className={cn('flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between', !primary && 'border-t pt-2.5 first:border-t-0 first:pt-0')}>
      <div className="min-w-0">
        <div className={cn('truncate font-medium', primary ? 'text-sm' : 'text-[13px]')}>{fileLabel(file)}</div>
        <div className="text-xs text-muted-foreground tabular-nums">{fileMeta(file)}</div>
      </div>
      <Button variant={primary ? 'default' : 'outline'} size={primary ? 'lg' : 'sm'} className="shrink-0 px-3" asChild>
        <a href={file.url} rel="noopener" aria-label={`${fileLabel(file)}, ${file.name}`}>
          <Download aria-hidden />
          Download
        </a>
      </Button>
    </div>
  );
}

function Unavailable({ app }: { app: AppDownloads }) {
  const failed = app.status === 'unavailable';
  return (
    <Alert>
      <TriangleAlert aria-hidden />
      <AlertTitle>{failed ? 'Temporarily unavailable' : 'Not published yet'}</AlertTitle>
      <AlertDescription>
        {failed ? 'We could not load this download right now. Try again in a few minutes, or ' : 'The first release is on its way. Check back soon, or '}
        <a href={app.releasesUrl} target="_blank" rel="noopener noreferrer">
          see the releases page
        </a>
        .
      </AlertDescription>
    </Alert>
  );
}

function Notes({ items }: { items: { os: Os; text: string }[] }) {
  if (!items.length) return null;
  return (
    <ul className="space-y-1.5 rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
      {items.map((n) => (
        <li key={n.os} className="flex gap-2">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            <strong className="font-medium text-foreground">{NOTE_LABEL[n.os]}:</strong> {n.text}
          </span>
        </li>
      ))}
    </ul>
  );
}

function ProductCard({
  icon: Icon,
  title,
  description,
  mine,
  children,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  mine: boolean;
  children: React.ReactNode;
}) {
  return (
    <Card className={cn(mine && 'ring-2 ring-primary/40')}>
      <CardHeader>
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-accent text-accent-foreground">
            <Icon className="size-5" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <CardTitle className="flex flex-wrap items-center gap-2 text-base font-semibold">
              {title}
              {mine && (
                <Badge variant="secondary">
                  <Sparkles aria-hidden />
                  For this device
                </Badge>
              )}
            </CardTitle>
            <CardDescription className="mt-0.5">{description}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">{children}</CardContent>
    </Card>
  );
}

/** Downloads for one app: the file for this device first, then every other build. */
function Files({ app, device, appName }: { app: AppDownloads; device: Device; appName: string }) {
  if (!app.files.length) return <Unavailable app={app} />;
  const best = recommendFile(app.files, device);
  const rest = app.files.filter((f) => f !== best);
  const oses = [...new Set(app.files.map((f) => f.os))].sort((a, b) => Number(b === device.os) - Number(a === device.os));
  const notes = oses.flatMap((os) => {
    const text = installNote(os, appName);
    return text ? [{ os, text }] : [];
  });
  const macWithoutChip = device.os === 'macos' && !best && app.files.some((f) => f.os === 'macos');
  return (
    <>
      {best && <FileButton file={best} primary />}
      {macWithoutChip && (
        <p className="text-xs text-muted-foreground">
          Not sure which Mac you have? Open Apple menu → About This Mac. &ldquo;Chip: Apple M…&rdquo; means Apple Silicon; &ldquo;Processor: Intel&rdquo; means Intel.
        </p>
      )}
      {rest.length > 0 && (
        <div className="space-y-2.5">
          {best && <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Other downloads</div>}
          {rest.map((f) => (
            <FileButton key={f.url} file={f} primary={false} />
          ))}
        </div>
      )}
      <Notes items={notes} />
    </>
  );
}

function IosCard({ mine }: { mine: boolean }) {
  const { isInstalled } = usePwaInstall();
  return (
    <ProductCard icon={Smartphone} title="FunPrinting for iPhone" description="Add FunPrinting to your Home Screen from Safari. It opens full screen like an app." mine={mine}>
      {isInstalled ? (
        <Alert>
          <CheckCircle2 aria-hidden />
          <AlertTitle>Already installed</AlertTitle>
          <AlertDescription>You are using the FunPrinting app from your Home Screen.</AlertDescription>
        </Alert>
      ) : (
        <IosInstallSteps />
      )}
    </ProductCard>
  );
}

function PhoneQr({ audience }: { audience: Audience }) {
  const [src, setSrc] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  useEffect(() => {
    let cancelled = false;
    const link = `${window.location.origin}${downloadPath(audience)}`;
    setUrl(link);
    import('qrcode')
      .then((QR) => QR.toString(link, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }))
      .then((svg) => {
        if (!cancelled) setSrc(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
      })
      .catch(() => {
        if (!cancelled) setSrc(null);
      });
    return () => {
      cancelled = true;
    };
  }, [audience]);
  if (!src) return null;
  return (
    <Card size="sm">
      <CardContent className="flex items-center gap-4">
        {/* eslint-disable-next-line @next/next/no-img-element -- generated data URL */}
        <img src={src} alt={`QR code for ${url}`} width={112} height={112} className="size-28 shrink-0 rounded-md bg-white p-1" />
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-1.5 font-medium">
            <QrCode className="size-4" aria-hidden />
            Installing on a phone?
          </div>
          <p className="text-xs text-muted-foreground">Scan this with your phone camera to open this page there.</p>
          <p className="truncate font-mono text-xs text-muted-foreground">{url.replace(/^https?:\/\//, '')}</p>
        </div>
      </CardContent>
    </Card>
  );
}

function Section({ audience, catalog, device }: { audience: Audience; catalog: DownloadsCatalog; device: Device }) {
  const order = productOrder(audience, device.os);
  const mineFor = (p: Product) => device.os !== null && order[0] === p && (p === 'desktop' ? !isPhone(device.os) : p === device.os);
  const apps = audience === 'shop' ? catalog.shop : catalog.customer;

  const cards: Record<Product, React.ReactNode> = {
    android:
      audience === 'shop' ? (
        <ProductCard key="android" icon={Store} title="FunPrinting Partner for Android" description="Get new orders, accept them and print to a Wi-Fi printer from your phone." mine={mineFor('android')}>
          <Files app={apps.android} device={device} appName="FunPrinting Partner" />
        </ProductCard>
      ) : (
        <ProductCard key="android" icon={Smartphone} title="FunPrinting for Android" description="Order prints, pay and track your orders from your phone." mine={mineFor('android')}>
          <Files app={apps.android} device={device} appName="FunPrinting" />
        </ProductCard>
      ),
    desktop:
      audience === 'shop' ? (
        <ProductCard key="desktop" icon={Printer} title="FunPrinting Partner for PC" description="The print station for your shop computer. Paid orders arrive and print on your shop printer." mine={mineFor('desktop')}>
          <Files app={apps.desktop} device={device} appName="FunPrinting Partner" />
        </ProductCard>
      ) : (
        <ProductCard key="desktop" icon={Laptop} title="FunPrinting for desktop" description="Windows, macOS and Linux. Upload documents straight from your computer." mine={mineFor('desktop')}>
          <Files app={apps.desktop} device={device} appName="FunPrinting" />
        </ProductCard>
      ),
    ios: <IosCard key="ios" mine={mineFor('ios')} />,
  };

  return (
    <div className="space-y-4">
      {audience === 'shop' && device.os === 'ios' && (
        <Alert>
          <Info aria-hidden />
          <AlertTitle>No iPhone app for print shops yet</AlertTitle>
          <AlertDescription>Run your shop from an Android phone or a Windows or Mac computer.</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-4">{order.map((p) => cards[p])}</div>
    </div>
  );
}

function ReleaseLinks({ catalog }: { catalog: DownloadsCatalog }) {
  const links = [
    { label: 'FunPrinting for Android', url: catalog.customer.android.releasesUrl },
    { label: 'FunPrinting for desktop', url: catalog.customer.desktop.releasesUrl },
    { label: 'FunPrinting Partner for Android', url: catalog.shop.android.releasesUrl },
    { label: 'FunPrinting Partner for PC', url: catalog.shop.desktop.releasesUrl },
  ];
  // Both Android apps usually come from one repo: one link per releases page
  const unique = links.filter((l, i) => links.findIndex((o) => o.url === l.url) === i);
  return (
    <div className="flex items-start gap-2.5 rounded-xl border bg-muted/40 p-3.5 text-xs text-muted-foreground">
      <ShieldCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
      <p className="min-w-0">
        Official builds are published on GitHub Releases:{' '}
        {unique.map((l, i) => (
          <span key={l.url}>
            {i > 0 && ' · '}
            <a href={l.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 underline underline-offset-2 hover:text-foreground">
              {l.label}
              <ExternalLink className="size-3" aria-hidden />
            </a>
          </span>
        ))}
        . Only install FunPrinting from this page or those links.
      </p>
    </div>
  );
}

/**
 * `forParam` is the raw `?for=` value. Without one, a signed-in partner lands on the print shop
 * section once their session loads (unless they already picked a tab).
 */
export default function DownloadView({ catalog, forParam }: { catalog: DownloadsCatalog; forParam: string | null }) {
  const [audience, setAudience] = useState<Audience>(() => pickAudience(forParam));
  const [device, setDevice] = useState<Device>({ os: null, arch: null });
  const { data: session } = useSession();
  const role = (session?.user as { role?: string } | undefined)?.role ?? null;
  const picked = useRef(false);

  useEffect(() => {
    if (!picked.current && !forParam && role) setAudience(pickAudience(null, role));
  }, [forParam, role]);

  useEffect(() => {
    let cancelled = false;
    readDeviceSignals()
      .then((s) => {
        if (!cancelled) setDevice(detectDevice(s));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const choose = (value: string) => {
    const next: Audience = value === 'shop' ? 'shop' : 'customer';
    picked.current = true;
    setAudience(next);
    const url = new URL(window.location.href);
    if (next === 'shop') url.searchParams.set('for', 'shop');
    else if (role === 'partner') url.searchParams.set('for', 'customer');
    else url.searchParams.delete('for');
    window.history.replaceState(window.history.state, '', url.toString());
  };

  const empty = catalogIsEmpty(catalog);

  return (
    <div className="pb-20">
      <section className="border-b bg-[radial-gradient(60%_50%_at_50%_0%,var(--accent),transparent)]">
        <div className="mx-auto max-w-3xl px-4 py-14 text-center sm:px-6">
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Get the FunPrinting apps</h1>
          <p className="mx-auto mt-4 max-w-xl text-muted-foreground">
            Apps for ordering prints on your phone or computer, and for print shops that take orders.
          </p>
        </div>
      </section>

      <div className="mx-auto max-w-3xl space-y-6 px-4 pt-8 sm:px-6">
        {empty && (
          <Alert>
            <TriangleAlert aria-hidden />
            <AlertTitle>Downloads are temporarily unavailable</AlertTitle>
            <AlertDescription>
              We could not load the app downloads right now. Try again in a few minutes.
              {audience === 'customer' && ' You can still add FunPrinting to your iPhone Home Screen below.'}
            </AlertDescription>
          </Alert>
        )}

        <Tabs value={audience} onValueChange={choose} className="gap-6">
          <TabsList className="mx-auto h-10! w-full max-w-md">
            <TabsTrigger value="customer" className="text-sm">
              <Smartphone aria-hidden />
              For customers
            </TabsTrigger>
            <TabsTrigger value="shop" className="text-sm">
              <Store aria-hidden />
              For print shops
            </TabsTrigger>
          </TabsList>
          <TabsContent value="customer">
            <Section audience="customer" catalog={catalog} device={device} />
          </TabsContent>
          <TabsContent value="shop">
            <Section audience="shop" catalog={catalog} device={device} />
          </TabsContent>
        </Tabs>

        {device.os !== null && !isPhone(device.os) && <PhoneQr audience={audience} />}

        <ReleaseLinks catalog={catalog} />
      </div>
    </div>
  );
}
