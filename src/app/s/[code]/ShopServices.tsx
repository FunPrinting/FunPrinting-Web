'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ImageUp, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ServiceGrid } from '@/components/order/ServiceGrid';
import type { CatalogProduct, ProductId } from '@/lib/catalog';
import { serviceAction } from '@/lib/order/serviceStep';

/**
 * The shop page's service cards: tap one, then continue to /order with this shop and that
 * service chosen (/order?shop=<code>&product=<id>). Without a choice it opens /order with the shop.
 */
export function ShopServices({ shopCode, products }: { shopCode: string; products: CatalogProduct[] }) {
  const [selected, setSelected] = useState<ProductId | null>(null);
  const href = `/order?shop=${encodeURIComponent(shopCode)}${selected ? `&product=${encodeURIComponent(selected)}` : ''}`;
  const photos = serviceAction(selected) === 'photos';
  const label = selected ? (photos ? 'Continue to photos' : 'Continue to upload') : 'Upload files';
  const action = (
    <Button asChild size="lg" className="h-12 w-full text-base">
      <Link href={href}>
        {photos ? <ImageUp className="size-5" aria-hidden /> : <Upload className="size-5" aria-hidden />}
        {label}
      </Link>
    </Button>
  );

  return (
    <>
      {products.length ? (
        <ServiceGrid className="mt-3" products={products} selectedId={selected} onSelect={setSelected} shopChosen label="What you can print here" />
      ) : (
        <p className="mt-3 rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          This shop has not listed its services yet. You can still upload your files and see the price.
        </p>
      )}
      {/* Desktop: the header has "Upload files"; continuing with a chosen service shows here */}
      {selected ? <div className="mt-6 hidden sm:block sm:max-w-xs">{action}</div> : null}
      {/* Mobile: the main action stays in reach of the thumb */}
      <div
        className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 p-3 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:hidden"
        style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
      >
        {action}
      </div>
    </>
  );
}
