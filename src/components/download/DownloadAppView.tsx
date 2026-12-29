'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import {
  Apple,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Info,
  Laptop,
  Monitor,
  QrCode,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Store,
  Terminal,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { IosInstallSteps } from '@/components/InstallAppModal';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { usePwaInstall } from '@/hooks/usePwaInstall';
import { cn } from '@/lib/utils';
import { fileLabel, formatBytes, formatReleaseDate, type AppDownloads, type DownloadFile, type DownloadsCatalog, type Os } from '@/lib/downloads/catalog';
import { detectDevice, readDeviceSignals, type Device } from '@/lib/downloads/device';
import { DEVICES, appFor, deviceFiles, downloadPath, isPhoneOs, pickAudience, recommendedDevice, type Audience } from '@/lib/downloads/view';

interface DeviceMeta {
  name: string;
  /** One short line under the name on the card. */
  kind: string;
  icon: LucideIcon;
}

const DEVICE_META: Record<Os, DeviceMeta> = {
  android: { name: 'Android', kind: 'Phone or tablet', icon: Smartphone },
  ios: { name: 'iOS', kind: 'iPhone or iPad', icon: Apple },
  windows: { name: 'Windows', kind: 'Desktop · Windows 10/11', icon: Monitor },
  macos: { name: 'macOS', kind: 'Desktop · Apple Silicon & Intel', icon: Laptop },
  linux: { name: 'Linux', kind: 'Desktop · AppImage', icon: Terminal },
};

const APP_NAME: Record<Audience, string> = { customer: 'FunPrinting', shop: 'FunPrinting Partner' };

/** One line under "<App> for <OS>". */
function appLine(audience: Audience, os: Os): string {
  if (audience === 'shop') {
    if (os === 'android') return 'Get new orders, accept them and print to a Wi-Fi printer from your phone.';
    if (os === 'ios') return 'There is no iPhone app for print shops.';
    return 'The print station for your shop computer. Paid orders print on your shop printer.';
  }
  if (os === 'android') return 'Order prints, pay and track your orders from your phone.';
  if (os === 'ios') return 'Add FunPrinting to your Home Screen. It opens full screen like an app.';
  return 'Upload documents and order prints straight from your computer.';
}

/** The install step, shown under the download buttons. */
function installNote(os: Os, appName: string): string | null {
  switch (os) {
    case 'android':
      return 'Open the downloaded APK and allow installs from your browser if Android asks, then tap Install.';
    case 'windows':
      return 'Run the .exe installer. If SmartScreen says it protected your PC, click More info, then Run anyway.';
    case 'macos':
      return `Drag ${appName} to Applications. The first time, right-click it and choose Open.`;
    case 'linux':
      return 'Make the AppImage executable (Properties → Allow executing, or chmod +x), then open it.';
    default:
      return null;
  }
}

/** Glowing green border for the detected device (with a "Recommended" badge, never colour alone). */
const RECOMMENDED_GLOW =
  'border-success shadow-[0_0_0_3px_color-mix(in_oklch,var(--success)_18%,transparent),0_0_22px_-2px_color-mix(in_oklch,var(--success)_45%,transparent)]';

function DeviceCard({ os, selected, recommended, onSelect }: { os: Os; selected: boolean; recommended: boolean; onSelect: () => void }) {
  const { name, kind, icon: Icon } = DEVICE_META[os];
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        'relative flex min-h-11 w-full min-w-0 flex-col gap-3 rounded-2xl border-2 bg-card p-4 text-left transition-[border-color,box-shadow,background-color] duration-200 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
        recommended ? RECOMMENDED_GLOW : selected ? 'border-primary' : 'border-border hover:border-muted-foreground/40',
        selected && 'bg-accent/60',
      )}
    >
      <span className="flex items-start justify-between gap-2">
        <span aria-hidden className={cn('grid size-10 shrink-0 place-items-center rounded-xl', selected ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground')}>
          <Icon className="size-5" />
        </span>
        {selected ? (
          <CheckCircle2 aria-hidden className="size-5 shrink-0 text-primary" />
        ) : (
          <span aria-hidden className="size-5 shrink-0 rounded-full border-2 border-border" />
        )}
      </span>
      <span className="min-w-0 space-y-0.5">
        <span className="block truncate text-base font-semibold text-foreground">{name}</span>
        <span className="block text-sm text-muted-foreground">{kind}</span>
      </span>
      {recommended && (
        <Badge className="self-start border-success/30 bg-success/10 text-success">
          <Sparkles aria-hidden />
          Recommended
        </Badge>
      )}
    </button>
  );
}

function StepHeading({ n, id, children }: { n: number; id: string; children: React.ReactNode }) {
  return (
    <h2 id={id} className="flex items-center gap-2.5 text-base font-semibold text-foreground">
      <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-primary text-sm font-bold text-primary-foreground tabular-nums">
        {n}
      </span>
      {children}
    </h2>
  );
}

function AudienceSwitch({ value, onChange }: { value: Audience; onChange: (next: Audience) => void }) {
  const options: { id: Audience; label: string; icon: LucideIcon }[] = [
    { id: 'customer', label: APP_NAME.customer, icon: Smartphone },
    { id: 'shop', label: APP_NAME.shop, icon: Store },
  ];
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <div role="radiogroup" aria-label="Which app" className="inline-flex max-w-full rounded-xl bg-muted p-1">
        {options.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={value === id}
            onClick={() => onChange(id)}
            className={cn(
              'inline-flex h-9 min-w-0 items-center gap-1.5 rounded-lg px-3 text-sm font-medium whitespace-nowrap transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
              value === id ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Icon aria-hidden className="size-4 shrink-0" />
            {label}
          </button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{value === 'shop' ? 'For print shops that take FunPrinting orders.' : 'For ordering prints.'}</p>
    </div>
  );
}

function FileButton({ file, primary }: { file: DownloadFile; primary: boolean }) {
  const size = formatBytes(file.sizeBytes);
  return (
    <Button variant={primary ? 'default' : 'outline'} className={cn('w-full min-w-0', primary ? 'h-14 rounded-xl text-base font-semibold' : 'h-11 rounded-xl')} asChild>
      <a href={file.url} rel="noopener">
        <Download aria-hidden />
        <span className="truncate">{fileLabel(file)}</span>
        {size && <span className="shrink-0 text-xs tabular-nums opacity-80">({size})</span>}
      </a>
    </Button>
  );
}

function Pending({ app }: { app: AppDownloads | null }) {
  const failed = app?.status === 'unavailable';
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge className="border-warning/30 bg-warning/10 text-warning">
          {failed ? <TriangleAlert aria-hidden /> : <Clock aria-hidden />}
          {failed ? 'Temporarily unavailable' : 'Pending release'}
        </Badge>
        <span>{failed ? 'We could not reach GitHub Releases. Try again in a few minutes.' : 'Installer is not published yet on GitHub Releases.'}</span>
      </div>
      {app && (
        <Button className="h-12 w-full rounded-xl text-base" asChild>
          <a href={app.releasesUrl} target="_blank" rel="noopener noreferrer">
            Check GitHub Releases
            <ExternalLink aria-hidden />
          </a>
        </Button>
      )}
    </div>
  );
}

function Files({ app, os, device }: { app: AppDownloads | null; os: Os; device: Device }) {
  const { primary, secondary } = deviceFiles(app?.files ?? [], os, device);
  if (!primary) return <Pending app={app} />;
  const released = formatReleaseDate(primary.publishedAt);
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge className="border-success/30 bg-success/10 text-success">{primary.version}</Badge>
        {released && <span>Released {released}</span>}
      </div>
      <div className="flex flex-col gap-2">
        <FileButton file={primary} primary />
        {secondary && <FileButton file={secondary} primary={false} />}
      </div>
      <p className="text-xs break-words text-muted-foreground">
        File: <span className="font-mono">{[primary, secondary].filter(Boolean).map((f) => f!.name).join(' · ')}</span>
      </p>
    </div>
  );
}

function IosBody({ audience, isInstalled }: { audience: Audience; isInstalled: boolean }) {
  if (audience === 'shop') {
    return (
      <Alert>
        <Info aria-hidden />
        <AlertTitle>No iPhone app for print shops</AlertTitle>
        <AlertDescription>Run your shop from the Android app, or the print station on a Windows, Mac or Linux computer. Pick that device above.</AlertDescription>
      </Alert>
    );
  }
  if (isInstalled) {
    return (
      <Alert>
        <CheckCircle2 aria-hidden />
        <AlertTitle>Already installed</AlertTitle>
        <AlertDescription>You are using the FunPrinting app from your Home Screen.</AlertDescription>
      </Alert>
    );
  }
  return <IosInstallSteps />;
}

function DownloadCard({
  audience,
  os,
  catalog,
  device,
  isInstalled,
}: {
  audience: Audience;
  os: Os;
  catalog: DownloadsCatalog;
  device: Device;
  isInstalled: boolean;
}) {
  const { name, icon: Icon } = DEVICE_META[os];
  const appName = APP_NAME[audience];
  const note = installNote(os, appName);
  const app = appFor(catalog, audience, os);
  const hasFile = os !== 'ios' && deviceFiles(app?.files ?? [], os, device).primary !== null;
  return (
    <div className="space-y-4 rounded-2xl border bg-card p-5">
      <div className="flex min-w-0 items-center gap-3">
        <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
          <Icon className="size-5" />
        </span>
        <div className="min-w-0">
          <h3 className="text-lg leading-snug font-bold text-foreground">
            {appName} for {name}
          </h3>
          <p className="text-sm text-muted-foreground">{appLine(audience, os)}</p>
        </div>
      </div>
      {os === 'ios' ? <IosBody audience={audience} isInstalled={isInstalled} /> : <Files app={app} os={os} device={device} />}
      {hasFile && note && <p className="text-sm text-muted-foreground">{note}</p>}
    </div>
  );
}

function PwaRow({ pwa }: { pwa: ReturnType<typeof usePwaInstall> }) {
  const { canInstallNative, isInstalled, promptInstall } = pwa;
  const [installing, setInstalling] = useState(false);
  const [done, setDone] = useState(false);
  if (!done && (!canInstallNative || isInstalled)) return null;
  const install = async () => {
    setInstalling(true);
    const res = await promptInstall();
    setInstalling(false);
    if (res === 'accepted') setDone(true);
  };
  return (
    <div className="rounded-2xl border bg-card p-5">
      {done ? (
        <Alert>
          <CheckCircle2 aria-hidden />
          <AlertTitle>Web app installed</AlertTitle>
          <AlertDescription>You can now open FunPrinting from your home screen or desktop.</AlertDescription>
        </Alert>
      ) : (
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground">Prefer the browser web app?</h2>
            <p className="text-xs text-muted-foreground">Install the lightweight web app directly from this browser instead of downloading an installer.</p>
          </div>
          <Button variant="outline" onClick={install} disabled={installing} className="h-10 shrink-0 rounded-xl px-4">
            <CheckCircle2 aria-hidden />
            {installing ? 'Opening…' : 'Install web app'}
          </Button>
        </div>
      )}
    </div>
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
    <div className="flex items-center gap-3 rounded-xl border bg-card p-3">
      {/* eslint-disable-next-line @next/next/no-img-element -- generated data URL */}
      <img src={src} alt={`QR code for ${url}`} width={72} height={72} className="size-18 shrink-0 rounded-md bg-white p-0.5" />
      <div className="min-w-0 space-y-0.5">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <QrCode className="size-4" aria-hidden />
          Installing on a phone?
        </div>
        <p className="text-xs text-muted-foreground">Scan this with your phone camera to open this page there.</p>
        <p className="truncate font-mono text-xs text-muted-foreground">{url.replace(/^https?:\/\//, '')}</p>
      </div>
    </div>
  );
}

function ReleaseLinks({ catalog }: { catalog: DownloadsCatalog }) {
  const links = [
    { label: 'mobile releases', url: catalog.customer.android.releasesUrl },
    { label: 'desktop releases', url: catalog.customer.desktop.releasesUrl },
    { label: 'partner mobile releases', url: catalog.shop.android.releasesUrl },
    { label: 'print station releases', url: catalog.shop.desktop.releasesUrl },
  ];
  // Both Android apps usually come from one repo: one link per releases page
  const unique = links.filter((l, i) => links.findIndex((o) => o.url === l.url) === i);
  return (
    <div className="flex items-start gap-2.5 rounded-xl border bg-muted/60 p-3.5 text-xs text-muted-foreground">
      <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
      <p className="min-w-0">
        Official FunPrinting builds are published directly from GitHub Releases:{' '}
        {unique.map((l, i) => (
          <span key={l.url}>
            {i > 0 && (i === unique.length - 1 ? ' and ' : ', ')}
            <a href={l.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">
              {l.label}
            </a>
          </span>
        ))}
        . Only download installers from those verified links.
      </p>
    </div>
  );
}

/**
 * `forParam` is the raw `?for=` value. Without one, a signed-in partner gets the partner app once
 * their session loads (unless they already picked one).
 */
export default function DownloadAppView({ catalog, forParam }: { catalog: DownloadsCatalog; forParam: string | null }) {
  const router = useRouter();
  const pwa = usePwaInstall();
  const [audience, setAudience] = useState<Audience>(() => pickAudience(forParam));
  const [device, setDevice] = useState<Device>({ os: null, arch: null });
  const [os, setOs] = useState<Os | null>(null);
  const { data: session } = useSession();
  const role = (session?.user as { role?: string } | undefined)?.role ?? null;
  const pickedAudience = useRef(false);
  const pickedOs = useRef(false);

  useEffect(() => {
    if (!pickedAudience.current && !forParam && role) setAudience(pickAudience(null, role));
  }, [forParam, role]);

  useEffect(() => {
    let cancelled = false;
    readDeviceSignals()
      .then((s) => {
        if (cancelled) return;
        const found = detectDevice(s);
        setDevice(found);
        if (!pickedOs.current && found.os) setOs(found.os);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const chooseAudience = (next: Audience) => {
    pickedAudience.current = true;
    setAudience(next);
    const url = new URL(window.location.href);
    if (next === 'shop') url.searchParams.set('for', 'shop');
    else if (role === 'partner') url.searchParams.set('for', 'customer');
    else url.searchParams.delete('for');
    window.history.replaceState(window.history.state, '', url.toString());
  };

  const chooseOs = (next: Os) => {
    pickedOs.current = true;
    setOs(next);
  };

  const goBack = () => {
    if (window.history.length > 1) router.back();
    else router.push('/');
  };

  const recommended = recommendedDevice(audience, device.os);
  const onDesktop = device.os !== null && !isPhoneOs(device.os);

  return (
    <div className="mx-auto w-full max-w-4xl space-y-8 px-4 py-6 pb-16 sm:px-6 sm:py-8">
      <div className="space-y-5">
        <div className="space-y-1">
          <button
            type="button"
            onClick={goBack}
            className="mb-1 inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft aria-hidden className="size-4" />
            Back
          </button>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">Get FunPrinting</h1>
          <p className="text-sm text-muted-foreground">Pick your device, then download.</p>
        </div>
        <AudienceSwitch value={audience} onChange={chooseAudience} />
      </div>

      <section aria-labelledby="step-device" className="space-y-3">
        <StepHeading n={1} id="step-device">
          Choose your device
        </StepHeading>
        <div role="radiogroup" aria-labelledby="step-device" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {DEVICES.map((d) => (
            <DeviceCard key={d} os={d} selected={os === d} recommended={recommended === d} onSelect={() => chooseOs(d)} />
          ))}
        </div>
      </section>

      <section aria-labelledby="step-download" className="space-y-3">
        <StepHeading n={2} id="step-download">
          Download
        </StepHeading>
        {os ? (
          <DownloadCard audience={audience} os={os} catalog={catalog} device={device} isInstalled={pwa.isInstalled} />
        ) : (
          <div className="rounded-2xl border bg-card p-5">
            <p className="text-sm text-muted-foreground">Choose your device above to see the download.</p>
          </div>
        )}
        {onDesktop && <PhoneQr audience={audience} />}
      </section>

      <PwaRow pwa={pwa} />

      <ReleaseLinks catalog={catalog} />
    </div>
  );
}
