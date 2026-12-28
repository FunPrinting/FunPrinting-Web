import { cache } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Clock, MapPin, Store, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ShopServices } from './ShopServices';
import { getPublicShop } from '@/lib/shops/public';
import { generateMetadata as seoMetadata } from '@/lib/seo';
import FpMap from '@/components/maps/FpMap';
import { addressMapLink, externalMapLinks, fromGeoJson, type FpMarker } from '@/lib/maps/helpers';

/**
 * /s/<code>: the page a shop's QR poster opens (when the customer app is not installed;
 * with the app, App Links / Universal Links open the app instead, see /.well-known/*).
 * Shows the shop and what it offers (the same service cards as /order); the chosen card
 * continues to /order with this shop and that service chosen.
 */

export const revalidate = 60;


const load = cache((code: string) => getPublicShop(code));

export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  const { code } = await params;
  const found = await load(code);
  if (!found) return { title: 'Shop not found | Fun Printing', robots: { index: false } };
  const city = found.shop.address.city;
  return seoMetadata({
    title: `Print at ${found.shop.name}`,
    description: `Upload your files and print at ${found.shop.name}${city ? `, ${city}` : ''}. Pay online and collect your prints at the shop.`,
    url: `/s/${found.shop.code}`,
  });
}

export default async function ShopPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const found = await load(code);
  if (!found) notFound();
  const { shop, products } = found;
  const orderHref = (product?: string) => `/order?shop=${encodeURIComponent(shop.code)}${product ? `&product=${encodeURIComponent(product)}` : ''}`;
  const address = [shop.address.street, shop.address.city, shop.address.state, shop.address.zipCode].filter(Boolean).join(', ');
  const point = fromGeoJson(shop.location?.coordinates);
  const links = point ? externalMapLinks(point, shop.name) : null;
  const mapUrl = links?.google ?? (address ? addressMapLink(`${shop.name}, ${address}`) : null);
  const marker: FpMarker | null = point ? { id: `shop:${shop.code}`, kind: 'shop', ...point, title: shop.name, subtitle: address || undefined, code: shop.code } : null;

  return (
    <main className="mx-auto w-full max-w-3xl px-4 pb-28 pt-6 sm:pb-10 sm:pt-10">
      <header className="space-y-3">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-accent px-2.5 py-0.5 text-xs font-medium text-accent-foreground">
          <Store className="size-3.5" aria-hidden />
          {shop.businessName !== shop.name ? shop.businessName : 'FunPrinting partner shop'}
        </span>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{shop.name}</h1>
        <div className="space-y-1.5 text-sm text-muted-foreground">
          {address ? (
            <p className="flex items-start gap-2">
              <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                {address}
                {mapUrl ? (
                  <>
                    {' · '}
                    <a href={mapUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline-offset-4 hover:underline">
                      Open in Google Maps
                    </a>
                  </>
                ) : null}
                {links ? (
                  <>
                    {' · '}
                    <a href={links.apple} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline-offset-4 hover:underline">
                      Apple Maps
                    </a>
                  </>
                ) : null}
              </span>
            </p>
          ) : mapUrl ? (
            <a href={mapUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 font-medium text-primary underline-offset-4 hover:underline">
              <MapPin className="size-4" aria-hidden />
              Open in Google Maps
            </a>
          ) : null}
          {shop.openHours ? (
            <p className="flex items-start gap-2">
              <Clock className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span className="whitespace-pre-line">{shop.openHours}</span>
            </p>
          ) : null}
        </div>
        {marker ? (
          <FpMap
            height={200}
            markers={[marker]}
            interactive={false}
            zoom={16}
            ariaLabel={`Map showing ${shop.name}`}
            fallbackAddress={address || undefined}
            fallbackLabel={shop.name}
            className="mt-3"
          />
        ) : null}
        <Button asChild size="lg" className="mt-2 hidden h-11 px-5 text-base sm:inline-flex">
          <Link href={orderHref()}>
            <Upload aria-hidden />
            Upload files
          </Link>
        </Button>
      </header>

      <section className="mt-8" aria-labelledby="services-heading">
        <h2 id="services-heading" className="text-base font-semibold">
          What you can print here
        </h2>
        <ShopServices shopCode={shop.code} products={products} />
      </section>

    </main>
  );
}
