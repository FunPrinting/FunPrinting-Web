import { notFound, redirect } from 'next/navigation';
import { getPublicShop } from '@/lib/shops/public';

/**
 * /s/<code>: the link in a shop's QR poster (and in App Links / Universal Links, which open the
 * customer app when it is installed, see /.well-known/*).
 *
 * Scanning the QR already chooses where to print, so the website goes straight to step 2 of
 * /order ("What to print") with this shop chosen. ?product=<id> is passed on (e.g. a poster
 * for passport photos opens the photo builder). Unknown or closed shops get not-found.tsx.
 */
export const dynamic = 'force-dynamic';

export default async function ShopLink({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { code } = await params;
  const found = await getPublicShop(code);
  if (!found) notFound();
  const product = (await searchParams).product;
  const qs = new URLSearchParams({ shop: found.shop.code, step: '2' });
  if (typeof product === 'string' && /^[a-z0-9_]{1,40}$/.test(product)) qs.set('product', product);
  redirect(`/order?${qs.toString()}`);
}
