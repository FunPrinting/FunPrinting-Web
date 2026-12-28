'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, ImageUp, QrCode, ReceiptText, Store, Upload } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getProduct, type CatalogProduct, type ProductId } from '@/lib/catalog';
import { isPhotoProductId, type PhotoProductId } from '@/lib/photo/layout';
import { isServiceOffered, serviceAction, serviceProducts } from '@/lib/order/serviceStep';
import type { ShopChoice } from '@/components/order/ShopPicker';
import { ServiceGrid } from '@/components/order/ServiceGrid';
import { ScanShopDialog } from '@/components/order/ScanShopDialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/** Products already known for a shop code (the QR-link fetch on /order returns them). */
export interface ShopProductsSeed {
  code: string;
  products: CatalogProduct[];
}

/** Where the chosen shop's products come from: its own catalogue, else its partner's. */
function catalogUrl(shop: ShopChoice | undefined): string | null {
  if (shop?.code) return `/api/shops/${encodeURIComponent(shop.code)}`;
  if (shop?.id) return `/api/partners/${encodeURIComponent(shop.id)}/catalog`;
  return null;
}

/** The chosen shop's products: undefined while loading, null without a shop or if they could not be loaded. */
function useShopProducts(shop: ShopChoice | undefined, seed: ShopProductsSeed | null | undefined): CatalogProduct[] | null | undefined {
  const url = catalogUrl(shop);
  const seeded = seed && shop?.code === seed.code ? seed.products : undefined;
  const [loaded, setLoaded] = useState<{ url: string; products: CatalogProduct[] | null } | null>(null);
  useEffect(() => {
    if (!url || seeded) return;
    let stale = false;
    fetch(url)
      .then((r) => r.json())
      .then((data) => {
        if (stale) return;
        setLoaded({ url, products: data?.success && Array.isArray(data.products) ? data.products : null });
      })
      .catch(() => !stale && setLoaded({ url, products: null }));
    return () => {
      stale = true;
    };
  }, [url, seeded]);
  if (!url) return null;
  if (seeded) return seeded;
  return loaded?.url === url ? loaded.products : undefined;
}

export interface ServiceStepProps {
  shop: ShopChoice | undefined;
  /** The shop from a QR link is still loading: don't ask the customer to choose one yet. */
  shopLoading?: boolean;
  shopProductsSeed?: ShopProductsSeed | null;
  selectedId: ProductId | null;
  onSelect: (id: ProductId) => void;
  /** Open the file chooser (document and finishing services). */
  onChooseFiles: () => void;
  /** Open the photo sheet builder; `offered` is what the shop does (undefined: all). */
  onChoosePhotos: (product: PhotoProductId, offered: PhotoProductId[] | undefined) => void;
  /** Show the shop chooser ("Change" / "Choose a shop"). */
  onChooseShop: () => void;
  /** A shop code was scanned or typed. */
  onShopCode: (code: string) => void;
  /** Documents are already in the order: the main button adds more, and the mobile bar gives way to the pay bar. */
  hasFiles: boolean;
  busy?: boolean;
  /** Step number badge, from the page. */
  stepBadge?: ReactNode;
}

/**
 * Step 1 of /order: tap a service card, then upload. With a shop, only its services and
 * prices; without one, every service and a nudge to choose a shop.
 */
export function ServiceStep({ shop, shopLoading, shopProductsSeed, selectedId, onSelect, onChooseFiles, onChoosePhotos, onChooseShop, onShopCode, hasFiles, busy, stepBadge }: ServiceStepProps) {
  const shopProducts = useShopProducts(shop, shopProductsSeed);
  const [scanOpen, setScanOpen] = useState(false);
  // A shop whose products could not be loaded behaves like no shop for the cards (all shown, no prices)
  const known = shopProducts ?? null;
  const products = useMemo(() => serviceProducts(known, selectedId), [known, selectedId]);
  const offered = isServiceOffered(known, selectedId);
  const selected = selectedId ? getProduct(selectedId) : undefined;
  const action = serviceAction(selectedId);
  const offeredPhotos = known ? known.map((p) => p.id).filter(isPhotoProductId) : undefined;
  const loading = shopLoading || (Boolean(shop) && shopProducts === undefined);
  const shopName = shop ? (shop.deliveryPoint ? `${shop.deliveryPoint} (${shop.name})` : shop.name) : null;

  const main = () => {
    if (action === 'photos' && isPhotoProductId(selectedId)) onChoosePhotos(selectedId, offeredPhotos?.length ? offeredPhotos : undefined);
    else onChooseFiles();
  };
  const mainLabel = action === 'photos' ? 'Choose photos' : hasFiles ? 'Add more files' : 'Choose files';

  return (
    <section aria-labelledby="service-step-title" className="rounded-xl bg-card text-sm text-card-foreground ring-1 ring-foreground/10">
      <div className="flex items-start gap-3 px-4 pt-4">
        {stepBadge}
        <div className="min-w-0 flex-1">
          <h2 id="service-step-title" className="font-heading text-base font-medium leading-snug">
            Choose a service
          </h2>
          {shopName ? (
            <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-muted-foreground">
              <Store className="size-4 shrink-0 text-primary" aria-hidden />
              <span className="truncate">
                Printing at <strong className="font-medium text-foreground">{shopName}</strong>
              </span>
              <span aria-hidden>·</span>
              <Button variant="link" size="sm" className="h-auto shrink-0 p-0" onClick={onChooseShop}>
                Change
              </Button>
            </p>
          ) : shopLoading ? (
            <p className="mt-0.5 text-muted-foreground">Opening the shop…</p>
          ) : (
            <p className="mt-0.5 text-muted-foreground">
              Choose a shop to see prices.{' '}
              <Button variant="link" size="sm" className="h-auto p-0 align-baseline" onClick={onChooseShop}>
                Choose a shop
              </Button>
            </p>
          )}
        </div>
      </div>

      <div className="px-4 pt-4">
        {loading ? (
          <div className="grid grid-cols-2 gap-2.5 min-[480px]:grid-cols-3 sm:gap-3" aria-busy="true" aria-label="Loading the shop’s services">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-32 rounded-xl" />
            ))}
          </div>
        ) : products.length ? (
          <ServiceGrid products={products} selectedId={selectedId} onSelect={onSelect} shopChosen={Boolean(known)} />
        ) : (
          <p className="rounded-xl border border-dashed p-6 text-center text-muted-foreground">
            This shop has not listed its services yet. You can still upload your files and see the price.
          </p>
        )}
        {!loading && known && selected && offered === false ? (
          <p role="alert" className="mt-3 flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 p-3 text-foreground">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            <span>
              {shopName} doesn’t offer {selected.label.toLowerCase()}. Choose another service, or{' '}
              <Button variant="link" size="sm" className="h-auto p-0 align-baseline" onClick={onChooseShop}>
                another shop
              </Button>
              .
            </span>
          </p>
        ) : null}
      </div>

      {/* The main action; on phones it stays at the bottom of the screen until documents are added */}
      <div
        className={cn(
          'mt-4 rounded-b-xl border-t bg-muted/40 p-3 sm:p-4',
          !hasFiles && 'max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-40 max-lg:rounded-none max-lg:bg-background/95 max-lg:pb-[max(0.75rem,env(safe-area-inset-bottom))] max-lg:backdrop-blur'
        )}
      >
        <div className="mx-auto max-w-6xl space-y-2">
          <Button size="lg" className="h-12 w-full text-base" onClick={main} disabled={busy || offered === false}>
            {action === 'photos' ? <ImageUp className="size-5" aria-hidden /> : <Upload className="size-5" aria-hidden />}
            {mainLabel}
          </Button>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="ghost" className="h-9" onClick={() => setScanOpen(true)}>
              <QrCode aria-hidden />
              Scan shop QR
            </Button>
            <Button variant="ghost" className="h-9" asChild>
              <Link href="/my-orders">
                <ReceiptText aria-hidden />
                My orders
              </Link>
            </Button>
          </div>
        </div>
      </div>

      <ScanShopDialog
        open={scanOpen}
        onOpenChange={setScanOpen}
        onCode={(code) => {
          setScanOpen(false);
          onShopCode(code);
        }}
      />
    </section>
  );
}
