import Link from 'next/link';
import { Store } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** /s/<code> for an unknown or deactivated shop. */
export default function ShopNotFound() {
  return (
    <main className="flex min-h-[60vh] items-center justify-center px-4">
      <div className="max-w-md text-center">
        <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-accent text-accent-foreground">
          <Store className="size-6" aria-hidden />
        </span>
        <h1 className="mt-4 text-2xl font-semibold">We can’t find this shop</h1>
        <p className="mt-2 text-muted-foreground">
          The QR code may be from a shop that is no longer on FunPrinting, or the code was typed wrong. You can still print at a shop near you.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Button asChild>
            <Link href="/order">Choose a shop near me</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/">Go home</Link>
          </Button>
        </div>
      </div>
    </main>
  );
}
