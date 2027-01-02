'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, CircleAlert, KeyRound } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { OrderDetailView } from '@/components/OrderDetailView';
import { guestTokenFor, rememberGuestOrder } from '@/lib/guest/deviceOrders';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * One order. Signed in: the account's order. Guest orders: the private link
 * /orders/<id>?t=<token> (the token is kept on this device and removed from the address
 * bar; the API gets it in a header, so it doesn't end up in server logs).
 */
export default function OrderDetailsPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const [order, setOrder] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scanQr, setScanQr] = useState(false);
  // undefined: not read yet; null: no guest token for this order on this device
  const [guestToken, setGuestToken] = useState<string | null | undefined>(undefined);
  const [guestView, setGuestView] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !id) return;
    const qs = new URLSearchParams(window.location.search);
    setScanQr(qs.get('scan') === 'qr');
    const fromUrl = qs.get('t');
    if (fromUrl) {
      rememberGuestOrder(id, fromUrl);
      qs.delete('t');
      const rest = qs.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}`);
    }
    setGuestToken(fromUrl || guestTokenFor(id));
  }, [id]);

  useEffect(() => {
    if (authLoading || guestToken === undefined) return;
    if (!isAuthenticated && !guestToken) router.push(`/auth/signin?callbackUrl=${encodeURIComponent(`/orders/${id}`)}`);
  }, [authLoading, isAuthenticated, router, id, guestToken]);

  useEffect(() => {
    if (!id || guestToken === undefined || authLoading) return;
    if (!isAuthenticated && !guestToken) return;
    const load = async () => {
      // The account's order first; a guest link token as the alternative
      const attempts: Array<Record<string, string>> = [];
      if (isAuthenticated) attempts.push({});
      if (guestToken) attempts.push({ 'x-guest-token': guestToken });
      for (const headers of attempts) {
        const res = await fetch(`/api/orders/${encodeURIComponent(id)}`, { headers, cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (data.success && data.order) {
          setGuestView(Boolean(data.guestView));
          setOrder(data.order);
          return;
        }
      }
      setError('We could not find this order.');
    };
    load().catch(() => setError('Could not load the order. Check your connection and try again.'));
  }, [isAuthenticated, authLoading, id, guestToken]);

  const pickupCode: string | undefined = order?.guest ? order.guestAccess?.pickupCode : undefined;
  const showPickupCode = Boolean(pickupCode && order?.deliveryOption?.type === 'pickup' && order?.paymentStatus === 'completed' && !['cancelled', 'refunded', 'completed', 'delivered'].includes(order?.status));

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2 mb-4">
        <Link href="/my-orders"><ArrowLeft />My orders</Link>
      </Button>
      {error ? (
        <Card className="mx-auto max-w-lg">
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <CircleAlert className="size-8 text-muted-foreground" aria-hidden />
            <p>{error}</p>
            <Button asChild variant="outline"><Link href="/my-orders">Back to My orders</Link></Button>
          </CardContent>
        </Card>
      ) : !order ? (
        <div className="grid gap-6 lg:grid-cols-5" role="status" aria-label="Loading order">
          <div className="space-y-6 lg:col-span-2">
            <Skeleton className="h-28 rounded-xl" />
            <Skeleton className="h-80 rounded-xl" />
          </div>
          <Skeleton className="h-[36rem] rounded-xl lg:col-span-3" />
        </div>
      ) : (
        <>
          <div className="mb-6">
            <h1 className="text-3xl font-semibold">Order <span className="font-mono">#{order.orderId}</span></h1>
            <p className="mt-1 text-muted-foreground">Need to change something? Contact the print shop or <Link href="/contact" className="underline">our support team</Link>.</p>
          </div>
          {showPickupCode ? (
            <Card className="mb-6 border-primary/30 bg-primary/5" data-testid="guest-pickup-code">
              <CardContent className="flex flex-wrap items-center justify-between gap-4 py-5">
                <div className="flex items-center gap-3">
                  <KeyRound className="size-6 text-primary" aria-hidden />
                  <div>
                    <p className="font-medium">Your pickup code</p>
                    <p className="text-sm text-muted-foreground">Tell the shop this code when you collect your prints. They can also check the name {order.guestAccess?.name ? <strong>{order.guestAccess.name}</strong> : 'on the order'}.</p>
                  </div>
                </div>
                <span className="font-mono text-3xl font-semibold tracking-[0.3em]" aria-label={`Pickup code ${String(pickupCode).split('').join(' ')}`}>{pickupCode}</span>
              </CardContent>
            </Card>
          ) : null}
          {guestView && !isAuthenticated ? (
            <p className="mb-6 rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground">
              This is a private link to your order, kept on this device. <Link href={`/auth/signin?callbackUrl=${encodeURIComponent('/my-orders')}`} className="font-medium text-primary underline-offset-4 hover:underline">Sign in</Link> to keep it in your account and chat with the shop.
            </p>
          ) : null}
          <OrderDetailView order={order} mode="user" scanQr={scanQr && !guestView} onOrderUpdated={setOrder} />
        </>
      )}
    </div>
  );
}
