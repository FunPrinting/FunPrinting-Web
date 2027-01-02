'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  ChevronDown,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  LogOut,
  Menu,
  MessageSquare,
  Package,
  Printer,
  Shield,
  Mail,
  ShoppingCart,
  Store,
  User,
} from 'lucide-react';
import { useAdminInfo } from '@/hooks/useAdminInfo';
import { useAuth } from '@/hooks/useAuth';
import { usePwaInstall } from '@/hooks/usePwaInstall';
import { InstallAppModal } from '@/components/InstallAppModal';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';

type SessionUser = {
  name?: string | null;
  email?: string | null;
  image?: string | null;
  role?: string;
  profilePicture?: string;
};

const STORE_LINKS = [
  { href: '/order', label: 'Order' },
  { href: '/templates', label: 'Templates' },
  { href: '/my-orders', label: 'My orders' },
  { href: '/messages', label: 'Messages', requireAuth: true },
  { href: '/my-templates', label: 'My templates', requireAuth: true },
  { href: '/partner', label: 'Partner program' },
  { href: '/contact', label: 'Contact' },
];

const INSTALL_PILL =
  'ml-1 inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/5 px-2.5 py-1 text-xs font-semibold text-primary transition-all hover:bg-primary/10 hover:border-primary/40 focus:outline-none focus:ring-2 focus:ring-primary/20 cursor-pointer';

/** Profile and My templates: behind the account row in the phone menu. */
const ACCOUNT_LINKS = [
  { href: '/profile', label: 'Profile', icon: User },
  { href: '/my-templates', label: 'My templates', icon: FileText },
];
/** Order of the always-visible links in the phone menu. */
const MAIN_ORDER = ['/order', '/my-orders', '/messages', '/templates', '/partner', '/contact'];
const MAIN_ICONS: Record<string, typeof User> = {
  '/order': Printer,
  '/my-orders': Package,
  '/messages': MessageSquare,
  '/templates': FileText,
  '/partner': Store,
  '/contact': Mail,
};
const ACCOUNT_OPEN_KEY = 'fp.drawer.accountOpen';

/** One phone-menu row: 44px tall, 20px icon, 15px text. */
function DrawerLink({ href, icon: Icon, label, active, onNavigate }: { href: string; icon?: typeof User; label: string; active: boolean; onNavigate: () => void }) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex min-h-11 items-center gap-3 rounded-xl px-3 text-[15px] font-medium transition-colors hover:bg-muted',
        active ? 'bg-accent text-accent-foreground' : 'text-foreground'
      )}
    >
      {Icon ? <Icon className={cn('size-5', active ? 'text-accent-foreground' : 'text-muted-foreground')} aria-hidden /> : null}
      <span>{label}</span>
    </Link>
  );
}

function initials(user?: SessionUser) {
  const s = (user?.name || user?.email || '?').trim();
  const parts = s.split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

function useActive() {
  const pathname = usePathname();
  return (href: string) => (href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`));
}

/**
 * Dynamically resolves the admin portal URL:
 * - On production/custom domain (e.g. www.funprinting.store): https://admin.funprinting.store
 * - On local development (localhost:3000): http://admin.localhost:3000
 */
function useAdminPortalUrl() {
  const [adminUrl, setAdminUrl] = useState('/admin');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const { hostname, protocol, port } = window.location;
      const lower = hostname.toLowerCase();
      const portSuffix = port ? `:${port}` : '';

      // If already on the admin subdomain, root '/' is the admin portal
      if (lower.startsWith('admin.')) {
        setAdminUrl('/');
        return;
      }

      // Platform domains (*.vercel.app) serve /admin directly without a wildcard subdomain
      if (lower.endsWith('.vercel.app')) {
        setAdminUrl('/admin');
        return;
      }

      // Strip leading 'www.' from host
      const apex = lower.replace(/^www\./, '');
      setAdminUrl(`${protocol}//admin.${apex}${portSuffix}`);
    }
  }, []);

  return adminUrl;
}

/**
 * Checks if the current session is an admin:
 * - Returns true if user.role === 'admin'
 * - Also checks /api/auth/check-admin for allowlisted admin emails (even if role is 'partner')
 */
function useIsAdmin(user?: SessionUser | null) {
  const [isAdmin, setIsAdmin] = useState(false);

  useEffect(() => {
    if (!user) {
      setIsAdmin(false);
      return;
    }

    if (user.role === 'admin') {
      setIsAdmin(true);
      return;
    }

    let cancelled = false;
    fetch('/api/auth/check-admin', { cache: 'no-store' })
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && data.isAdmin) {
          setIsAdmin(true);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [user]);

  return isAdmin;
}

function UserMenu({
  user,
  isAdmin,
  adminUrl,
  onSignOut,
}: {
  user: SessionUser;
  isAdmin: boolean;
  adminUrl: string;
  onSignOut: () => Promise<void> | void;
}) {
  const [signingOut, setSigningOut] = useState(false);
  const image = user.image || user.profilePicture || undefined;
  const isPartner = user.role === 'partner' || isAdmin;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="rounded-full" aria-label="Account menu">
          <Avatar className="size-8">
            {image ? <AvatarImage src={image} alt="" /> : null}
            <AvatarFallback className="bg-accent text-xs font-semibold text-accent-foreground">
              {initials(user)}
            </AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 p-2">
        <DropdownMenuLabel className="font-normal px-2 py-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-semibold">{user.name || 'Your account'}</span>
            <div className="flex gap-1 shrink-0">
              {isAdmin && (
                <Badge variant="secondary" className="text-[10px] h-4 px-1.5 font-bold">
                  Admin
                </Badge>
              )}
              {user.role === 'partner' && (
                <Badge variant="outline" className="text-[10px] h-4 px-1.5">
                  Partner
                </Badge>
              )}
            </div>
          </div>
          <div className="truncate text-xs text-muted-foreground mt-0.5">{user.email}</div>
        </DropdownMenuLabel>

        {/* Management Section (Admin / Partner) */}
        {(isAdmin || isPartner) && (
          <>
            <DropdownMenuSeparator />
            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Management
            </div>
            {isAdmin && (
              <DropdownMenuItem asChild className="cursor-pointer font-medium text-primary focus:text-primary">
                <a href={adminUrl} target="_blank" rel="noopener noreferrer">
                  <Shield className="size-4 text-primary" />
                  <span>Admin portal</span>
                  <ExternalLink className="ml-auto size-3 opacity-60" />
                </a>
              </DropdownMenuItem>
            )}
            {isPartner && (
              <DropdownMenuItem asChild className="cursor-pointer">
                <Link href="/partner/dashboard">
                  <Store className="size-4" />
                  <span>Partner dashboard</span>
                </Link>
              </DropdownMenuItem>
            )}
          </>
        )}

        {/* Account Section */}
        <DropdownMenuSeparator />
        <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          Account
        </div>
        <DropdownMenuItem asChild className="cursor-pointer">
          <Link href="/profile">
            <User className="size-4" />
            <span>Profile</span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild className="cursor-pointer">
          <Link href="/my-orders">
            <Package className="size-4" />
            <span>My orders</span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild className="cursor-pointer">
          <Link href="/messages">
            <MessageSquare className="size-4" />
            <span>Messages</span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild className="cursor-pointer">
          <Link href="/my-templates">
            <FileText className="size-4" />
            <span>My templates</span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild className="cursor-pointer">
          <Link href="/download">
            <Download className="size-4" />
            <span>Get the app</span>
          </Link>
        </DropdownMenuItem>

        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={signingOut}
          onSelect={(e) => {
            e.preventDefault();
            if (signingOut) return;
            setSigningOut(true);
            void onSignOut();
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

export default function Navbar() {
  const { adminInfo } = useAdminInfo();
  const { user, isAuthenticated, isLoading, logout } = useAuth();
  const {
    isInstalled,
    isIOS,
    isAndroid,
    isModalOpen,
    setIsModalOpen,
    triggerInstall,
    promptInstall,
    canInstallNative,
  } = usePwaInstall();
  const isAdmin = useIsAdmin(user as SessionUser);
  const adminUrl = useAdminPortalUrl();
  const isActive = useActive();
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  // Account links in the phone menu: closed by default, remembered on this device, open when you're on one of them
  const onAccountPage = ACCOUNT_LINKS.some((l) => isActive(l.href));
  const [accountPref, setAccountPref] = useState(false);
  useEffect(() => {
    try {
      setAccountPref(localStorage.getItem(ACCOUNT_OPEN_KEY) === '1');
    } catch {}
  }, []);
  const [accountOverride, setAccountOverride] = useState<boolean | null>(null);
  useEffect(() => setAccountOverride(null), [pathname]);
  const accountOpen = accountOverride ?? (accountPref || onAccountPage);
  const toggleAccount = () => {
    const next = !accountOpen;
    setAccountOverride(next);
    setAccountPref(next);
    try {
      localStorage.setItem(ACCOUNT_OPEN_KEY, next ? '1' : '0');
    } catch {}
  };

  const name = adminInfo?.name || 'Fun Printing';
  const links = STORE_LINKS.filter((l) => !l.requireAuth || isAuthenticated);
  const isPartner = (user as SessionUser)?.role === 'partner' || isAdmin;

  return (
    <header className="sticky top-0 z-50 border-b bg-background/80 backdrop-blur-md supports-[backdrop-filter]:bg-background/70">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-4 px-4 sm:px-6 lg:px-8">
        {/* Brand */}
        <Link href="/" className="flex shrink-0 items-center gap-2 rounded-md font-semibold tracking-tight">
          <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
            <Printer className="size-4" aria-hidden />
          </span>
          <span className="text-lg">{name}</span>
        </Link>

        {/* Desktop Navigation Links */}
        <nav aria-label="Main" className="hidden flex-1 items-center gap-1 lg:flex">
          {links.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              aria-current={isActive(l.href) ? 'page' : undefined}
              className={cn(
                'rounded-md px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
                isActive(l.href) && 'text-foreground'
              )}
            >
              {l.label}
            </Link>
          ))}

          {/* Install app (Desktop): the browser's install prompt when it has one, else the downloads page */}
          {!isInstalled &&
            (canInstallNative ? (
              <button
                onClick={triggerInstall}
                className={INSTALL_PILL}
                title="Install web app for fast access"
              >
                <Download className="size-3" />
                <span>Install app</span>
              </button>
            ) : (
              <Link href="/download" className={INSTALL_PILL} title="Get the FunPrinting apps">
                <Download className="size-3" />
                <span>Install app</span>
              </Link>
            ))}
        </nav>

        {/* Right side controls */}
        <div className="ml-auto flex items-center gap-1.5">
          <Button variant="ghost" size="icon" asChild aria-label="Cart">
            <Link href="/cart">
              <ShoppingCart />
            </Link>
          </Button>

          {/* Desktop User Menu */}
          <div className="hidden items-center gap-2 lg:flex">
            {isLoading ? (
              <Skeleton className="size-8 rounded-full" />
            ) : isAuthenticated && user ? (
              <UserMenu
                user={user as SessionUser}
                isAdmin={isAdmin}
                adminUrl={adminUrl}
                onSignOut={logout}
              />
            ) : (
              <>
                <Button variant="ghost" asChild>
                  <Link href="/auth/signin">Sign in</Link>
                </Button>
                <Button asChild>
                  <Link href="/order">Order prints</Link>
                </Button>
              </>
            )}
          </div>

          {/* Mobile Menu Drawer */}
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open menu">
                <Menu />
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="flex flex-col w-84 p-0">
              <SheetHeader className="border-b px-4 py-3">
                <SheetTitle className="text-left text-base font-semibold">{name}</SheetTitle>
              </SheetHeader>

              <div className="flex-1 overflow-y-auto">
                {/* 1. Account row: tap to show Profile and My templates (docs: drawer pattern like Gmail's account switcher) */}
                {isAuthenticated && user ? (
                  <div className="border-b">
                    <button
                      type="button"
                      onClick={toggleAccount}
                      aria-expanded={accountOpen}
                      aria-controls="drawer-account-links"
                      className="flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <Avatar className="size-10">
                        {(user as SessionUser).image ? (
                          <AvatarImage src={(user as SessionUser).image || undefined} alt="" />
                        ) : null}
                        <AvatarFallback className="bg-accent text-xs font-semibold text-accent-foreground">
                          {initials(user as SessionUser)}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-base font-semibold">{user.name || 'Your account'}</span>
                          {isAdmin && (
                            <Badge variant="secondary" className="text-[10px] h-4 px-1.5 font-bold shrink-0">
                              Admin
                            </Badge>
                          )}
                          {(user as SessionUser).role === 'partner' && (
                            <Badge variant="outline" className="text-[10px] h-4 px-1.5 shrink-0">
                              Partner
                            </Badge>
                          )}
                        </div>
                        <div className="truncate text-[13px] text-muted-foreground">{user.email}</div>
                      </div>
                      <span className="grid size-11 shrink-0 place-items-center" aria-hidden>
                        <ChevronDown className={cn('size-5 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none', accountOpen && 'rotate-180')} />
                      </span>
                      <span className="sr-only">{accountOpen ? 'Hide account links' : 'Show account links'}</span>
                    </button>
                    <div
                      id="drawer-account-links"
                      className={cn(
                        'grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none',
                        accountOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
                      )}
                      inert={!accountOpen}
                    >
                      {/* visibility also hides the folded links from taps and screen readers, after the 200 ms fold */}
                      <div className={cn('min-h-0 overflow-hidden transition-[visibility] duration-200 motion-reduce:transition-none', !accountOpen && 'invisible')}>
                        <div className="space-y-0.5 bg-muted/40 px-3 pb-3 pl-7">
                          {ACCOUNT_LINKS.map((l) => (
                            <DrawerLink key={l.href} href={l.href} icon={l.icon} label={l.label} active={isActive(l.href)} onNavigate={() => setOpen(false)} />
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : null}

                {/* 2. Management Section (Admin Portal + Partner Dashboard) */}
                {isAuthenticated && (isAdmin || isPartner) ? (
                  <div className="p-3 border-b space-y-1">
                    <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Management
                    </div>
                    {isAdmin && (
                      <Button
                        variant="outline"
                        asChild
                        className="w-full justify-start gap-2.5 h-10 border-primary/40 bg-primary/5 hover:bg-primary/10 text-primary font-medium"
                      >
                        <a href={adminUrl} target="_blank" rel="noopener noreferrer">
                          <Shield className="size-4 text-primary" />
                          <span>Admin portal</span>
                          <ExternalLink className="ml-auto size-3.5 opacity-60" />
                        </a>
                      </Button>
                    )}
                    {isPartner && (
                      <Button
                        variant="outline"
                        asChild
                        className="w-full justify-start gap-2.5 h-10"
                        onClick={() => setOpen(false)}
                      >
                        <Link href="/partner/dashboard">
                          <Store className="size-4" />
                          <span>Partner dashboard</span>
                        </Link>
                      </Button>
                    )}
                  </div>
                ) : null}

                {/* 3. Main links: My orders and Messages always visible (what returning customers open most) */}
                <div className="space-y-0.5 p-3">
                  {links
                    .filter((l) => l.href !== '/my-templates')
                    .sort((x, y) => MAIN_ORDER.indexOf(x.href) - MAIN_ORDER.indexOf(y.href))
                    .map((l) => (
                      <DrawerLink
                        key={l.href}
                        href={l.href}
                        icon={MAIN_ICONS[l.href]}
                        label={l.label}
                        active={isActive(l.href)}
                        onNavigate={() => setOpen(false)}
                      />
                    ))}
                </div>

                <div className="space-y-0.5 border-t p-3">
                  <DrawerLink href="/download" icon={Download} label="Get the app" active={isActive('/download')} onNavigate={() => setOpen(false)} />

                  {/* Install Web App Option (Mobile): only when the browser can install it right here */}
                  {!isInstalled && canInstallNative && (
                    <button
                      onClick={() => {
                        setOpen(false);
                        triggerInstall();
                      }}
                      className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-[15px] font-semibold text-primary bg-primary/5 hover:bg-primary/10 transition-colors"
                    >
                      <Download className="size-5" aria-hidden />
                      <span className="flex-1 text-left">Install web app</span>
                      <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-primary">
                        App
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {/* Bottom Footer Actions */}
              <div className="border-t p-4 bg-background">
                {isAuthenticated ? (
                  <Button
                    variant="ghost"
                    className="w-full justify-start gap-2.5 text-destructive hover:text-destructive hover:bg-destructive/10"
                    onClick={() => {
                      setOpen(false);
                      logout();
                    }}
                  >
                    <LogOut className="size-4" />
                    <span>Sign out</span>
                  </Button>
                ) : (
                  <div className="flex flex-col gap-2">
                    <Button asChild onClick={() => setOpen(false)}>
                      <Link href="/auth/signin">Sign in</Link>
                    </Button>
                    <Button variant="outline" asChild onClick={() => setOpen(false)}>
                      <Link href="/auth/signup">Create account</Link>
                    </Button>
                  </div>
                )}
              </div>
            </SheetContent>
          </Sheet>
        </div>
      </div>

      <InstallAppModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        isIOS={isIOS}
        isAndroid={isAndroid}
        canInstallNative={canInstallNative}
        onPromptInstall={promptInstall}
      />
    </header>
  );
}
