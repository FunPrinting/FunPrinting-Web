'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ClipboardList, ExternalLink, LayoutDashboard, Loader2, LogOut, MessageSquare, MonitorSmartphone, MoreHorizontal, Printer, Settings, Store, Wallet, type LucideIcon } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { PARTNER_PORTAL_NAV, type PartnerPortalHref } from '@/lib/partnerPortal';
import { cn } from '@/lib/utils';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';
import { usePartnerPortal } from './PartnerPortalContext';

const ICONS: Record<PartnerPortalHref, LucideIcon> = {
  '/partner/dashboard': LayoutDashboard,
  '/partner/orders': ClipboardList,
  '/partner/messages': MessageSquare,
  '/partner/shop': Store,
  '/partner/payouts': Wallet,
  '/partner/settings': Settings,
  '/partner/apps': MonitorSmartphone,
};

/** Bottom tab bar on phones; the rest sit behind "More". */
const MOBILE_TABS: PartnerPortalHref[] = ['/partner/dashboard', '/partner/orders', '/partner/messages', '/partner/shop'];

type SessionUser = { name?: string | null; email?: string | null; image?: string | null; profilePicture?: string };

function initials(user?: SessionUser) {
  const s = (user?.name || user?.email || '?').trim();
  const parts = s.split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

function useIsActive() {
  const pathname = usePathname();
  return (href: string) => pathname === href || pathname.startsWith(`${href}/`);
}

export function PartnerBrand({ compact = false }: { compact?: boolean }) {
  return (
    <Link href="/partner/dashboard" className="flex shrink-0 items-center gap-2 rounded-md font-semibold tracking-tight">
      <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
        <Printer className="size-4" aria-hidden />
      </span>
      <span className={cn('text-base', compact && 'sr-only sm:not-sr-only')}>
        FunPrinting <span className="text-primary">Partner</span>
      </span>
    </Link>
  );
}

function PendingBadge({ count, className }: { count: number; className?: string }) {
  if (!count) return null;
  return (
    <span className={cn('rounded-full bg-destructive px-1.5 text-[11px] font-semibold leading-4 text-white tabular-nums', className)} aria-label={`${count} waiting for your OK`}>
      {count}
    </span>
  );
}

/** "Taking orders" switch: same rule as before, only approved shops can go online. */
function OnlineSwitch({ compact = false }: { compact?: boolean }) {
  const { partner, toggle } = usePartnerPortal();
  if (!partner) return null;
  const live = Boolean(partner.isOnline && partner.isActive);
  return (
    <div className={cn('flex items-center gap-2 rounded-md border px-2.5 py-1.5', live ? 'border-success/30 bg-success/5' : 'bg-muted/40')}>
      <span className={cn('size-2 rounded-full', live ? 'bg-success' : 'bg-muted-foreground/40')} aria-hidden />
      <Label htmlFor={compact ? 'online-mobile' : 'online'} className={cn('text-xs font-medium', compact && 'sr-only')}>
        {live ? 'Taking orders' : 'Not taking orders'}
      </Label>
      <Switch id={compact ? 'online-mobile' : 'online'} checked={Boolean(partner.isOnline)} disabled={!partner.isActive} onCheckedChange={(v) => toggle('isOnline', v)} />
    </div>
  );
}

export function PartnerAccountMenu() {
  const { user, logout } = useAuth();
  const { partner, role } = usePartnerPortal();
  const [signingOut, setSigningOut] = useState(false);
  const u = (user || {}) as SessionUser;
  const image = u.image || u.profilePicture || undefined;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="rounded-full" aria-label="Account menu">
          <Avatar className="size-8">
            {image ? <AvatarImage src={image} alt="" /> : null}
            <AvatarFallback className="bg-accent text-xs font-semibold text-accent-foreground">{initials(u)}</AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 p-2">
        <DropdownMenuLabel className="px-2 py-1.5 font-normal">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-semibold">{u.name || 'Your account'}</span>
            {partner ? (
              <Badge variant={role === 'owner' ? 'secondary' : 'outline'} className="h-4 shrink-0 px-1.5 text-[10px]">
                {role === 'owner' ? 'Owner' : 'Team member'}
              </Badge>
            ) : null}
          </div>
          <div className="mt-0.5 truncate text-xs text-muted-foreground">{u.email}</div>
          {partner?.businessName ? <div className="mt-1 truncate text-xs text-muted-foreground">{partner.businessName}</div> : null}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild className="cursor-pointer">
          <Link href="/">
            <ExternalLink className="size-4" />
            <span>Open customer site</span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={signingOut}
          onSelect={(e) => {
            e.preventDefault();
            if (signingOut) return;
            setSigningOut(true);
            void logout();
          }}
          className="cursor-pointer text-destructive focus:text-destructive"
        >
          {signingOut ? <Loader2 className="size-4 animate-spin" /> : <LogOut className="size-4" />}
          <span>{signingOut ? 'Signing out…' : 'Sign out'}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Portal header: brand, shop name, online switch and account on top; section tabs below (md+). Phones get a bottom tab bar. */
export function PartnerPortalNav() {
  const { partner, pendingCount } = usePartnerPortal();
  const isActive = useIsActive();
  const [moreOpen, setMoreOpen] = useState(false);
  const more = PARTNER_PORTAL_NAV.filter((l) => !MOBILE_TABS.includes(l.href));
  const moreActive = more.some((l) => isActive(l.href));

  return (
    <>
      <header className="sticky top-0 z-40 border-b bg-background">
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4 sm:px-6">
          <PartnerBrand compact />
          <span className="hidden h-5 w-px bg-border sm:block" aria-hidden />
          <span className="min-w-0 truncate text-sm font-medium text-muted-foreground" title={partner?.businessName}>{partner?.businessName}</span>
          <div className="ml-auto flex items-center gap-2">
            <div className="hidden md:block"><OnlineSwitch /></div>
            <div className="md:hidden"><OnlineSwitch compact /></div>
            <PartnerAccountMenu />
          </div>
        </div>
        <nav aria-label="Partner" className="mx-auto hidden h-10 max-w-7xl items-stretch gap-1 px-4 sm:px-6 md:flex">
          {PARTNER_PORTAL_NAV.map((l) => {
            const Icon = ICONS[l.href];
            const active = isActive(l.href);
            return (
              <Link
                key={l.href}
                href={l.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  '-mb-px flex items-center gap-1.5 border-b-2 border-transparent px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground',
                  active && 'border-primary text-foreground'
                )}
              >
                <Icon className="size-4" aria-hidden />
                {l.label}
                {l.href === '/partner/orders' ? <PendingBadge count={pendingCount} /> : null}
              </Link>
            );
          })}
        </nav>
      </header>

      <nav aria-label="Partner" className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t bg-background pb-[env(safe-area-inset-bottom)] md:hidden">
        {PARTNER_PORTAL_NAV.filter((l) => MOBILE_TABS.includes(l.href)).map((l) => {
          const Icon = ICONS[l.href];
          const active = isActive(l.href);
          return (
            <Link key={l.href} href={l.href} aria-current={active ? 'page' : undefined} className={cn('relative flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium text-muted-foreground', active && 'text-primary')}>
              <Icon className="size-5" aria-hidden />
              {l.label}
              {l.href === '/partner/orders' ? <PendingBadge count={pendingCount} className="absolute top-1 left-1/2 ml-2" /> : null}
            </Link>
          );
        })}
        <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
          <SheetTrigger asChild>
            <button type="button" className={cn('flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium text-muted-foreground', moreActive && 'text-primary')}>
              <MoreHorizontal className="size-5" aria-hidden />
              More
            </button>
          </SheetTrigger>
          <SheetContent side="bottom" className="p-0">
            <SheetHeader className="border-b px-4 py-3">
              <SheetTitle className="text-left text-base">More</SheetTitle>
            </SheetHeader>
            <div className="space-y-0.5 p-3 pb-6">
              {more.map((l) => {
                const Icon = ICONS[l.href];
                return (
                  <Link
                    key={l.href}
                    href={l.href}
                    onClick={() => setMoreOpen(false)}
                    aria-current={isActive(l.href) ? 'page' : undefined}
                    className={cn('flex items-center gap-3 rounded-md px-2.5 py-2.5 text-sm font-medium hover:bg-muted', isActive(l.href) && 'bg-accent text-accent-foreground')}
                  >
                    <Icon className="size-4 text-muted-foreground" aria-hidden />
                    {l.label}
                  </Link>
                );
              })}
              <Link href="/" onClick={() => setMoreOpen(false)} className="flex items-center gap-3 rounded-md px-2.5 py-2.5 text-sm font-medium hover:bg-muted">
                <ExternalLink className="size-4 text-muted-foreground" aria-hidden />
                Open customer site
              </Link>
            </div>
          </SheetContent>
        </Sheet>
      </nav>
    </>
  );
}
