'use client';
import { useEffect, useState } from 'react';
import type { CatalogProduct } from '@/lib/catalog';
import type { ShopChoice } from '@/components/order/ShopPicker';

/** Products already known for a shop code (the QR-link fetch on /order returns them). */
export interface ShopProductsSeed {
  code: string;
  products: CatalogProduct[];
}

/** Where the chosen shop's products come from: its own catalogue, else its partner's. */
export function catalogUrl(shop: ShopChoice | undefined): string | null {
  if (shop?.code) return `/api/shops/${encodeURIComponent(shop.code)}`;
  if (shop?.id) return `/api/partners/${encodeURIComponent(shop.id)}/catalog`;
  return null;
}

/** The chosen shop's products: undefined while loading, null without a shop or if they could not be loaded. */
export function useShopProducts(shop: ShopChoice | undefined, seed: ShopProductsSeed | null | undefined): CatalogProduct[] | null | undefined {
  const url = catalogUrl(shop);
  const seeded = seed && shop?.code === seed.code ? seed.products : undefined;
  const [loaded, setLoaded] = useState<{ url: string; products: CatalogProduct[] | null } | null>(null);
  useEffect(() => {
    if (!url || seeded) return;
    let stale = false;
    loadCatalog(url)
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


type CatalogResponse = { success?: boolean; products?: CatalogProduct[] } | null;
const cache = new Map<string, Promise<CatalogResponse>>();
/** One request per catalogue URL: the service step and the file cards share it. */
function loadCatalog(url: string): Promise<CatalogResponse> {
  let p = cache.get(url);
  if (!p) {
    p = fetch(url).then((r) => r.json() as Promise<CatalogResponse>);
    p.catch(() => cache.delete(url));
    cache.set(url, p);
    setTimeout(() => cache.delete(url), 60_000);
  }
  return p;
}
