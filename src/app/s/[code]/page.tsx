import { cache } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  ArrowRight,
  Book,
  BookOpen,
  Clock,
  FileText,
  FolderOpen,
  IdCard,
  Images,
  Layers,
  MapPin,
  Paperclip,
  Printer,
  ScrollText,
  SquareUser,
  Store,
  Upload,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import type { ProductIcon, ProductUnit } from '@/lib/catalog';
import { getPublicShop } from '@/lib/shops/public';
import { generateMetadata as seoMetadata } from '@/lib/seo';

/**
 * /s/<code>: the page a shop's QR poster opens (when the customer app is not installed;
 * with the app, App Links / Universal Links open the app instead, see /.well-known/*).
 * Shows the shop and what it offers; every card leads to /order with this shop chosen.
 */

export const revalidate = 60;

const ICONS: Record<ProductIcon, LucideIcon> = { FileText, Printer, ScrollText, BookOpen, Book, Paperclip, Layers, FolderOpen, SquareUser, IdCard, Images };
const UNIT: Record<ProductUnit, string> = { page: 'page', book: 'book', sheet: 'sheet', item: 'item' };

const load = cache((code: string) => getPublicShop(code));

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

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
  const coords = shop.location?.coordinates;
  const mapUrl = coords
    ? `https://www.google.com/maps/search/?api=1&query=${coords[1]},${coords[0]}`
    : address
      ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${shop.name}, ${address}`)}`
      : null;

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
                      Open in Maps
                    </a>
                  </>
                ) : null}
              </span>
            </p>
          ) : mapUrl ? (
            <a href={mapUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 font-medium text-primary underline-offset-4 hover:underline">
              <MapPin className="size-4" aria-hidden />
              Open in Maps
            </a>
          ) : null}
          {shop.openHours ? (
            <p className="flex items-start gap-2">
              <Clock className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span className="whitespace-pre-line">{shop.openHours}</span>
            </p>
          ) : null}
        </div>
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
        {products.length ? (
          <ul className="mt-3 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 md:grid-cols-3">
            {products.map((p) => {
              const Icon = ICONS[p.icon] ?? FileText;
              return (
                <li key={p.id}>
                  <Link href={orderHref(p.id)} className="group block h-full rounded-xl focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                    <Card className="h-full transition-colors group-hover:ring-primary/40">
                      <CardContent className="flex h-full items-start gap-3">
                        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                          <Icon className="size-5" aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block font-medium text-foreground">{p.label}</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">{p.description}</span>
                          <span className="mt-2 block text-sm font-semibold tabular-nums">
                            from {rupees(p.fromPrice)} <span className="font-normal text-muted-foreground">/ {UNIT[p.unit]}</span>
                          </span>
                        </span>
                        <ArrowRight className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
                      </CardContent>
                    </Card>
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-3 rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            This shop has not listed its services yet. You can still upload your files and see the price.
          </p>
        )}
      </section>

      {/* Mobile: the main action stays in reach of the thumb */}
      <div className="fixed inset-x-0 bottom-0 border-t bg-background/95 p-3 backdrop-blur supports-[backdrop-filter]:bg-background/80 sm:hidden">
        <Button asChild size="lg" className="h-12 w-full text-base">
          <Link href={orderHref()}>
            <Upload aria-hidden />
            Upload files
          </Link>
        </Button>
      </div>
    </main>
  );
}
