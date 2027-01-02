'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { getGuestOrders, type DeviceGuestOrder } from '@/lib/guest/deviceOrders';
import { StatusBadge } from '@/components/orders/OrderStatus';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
interface Row extends DeviceGuestOrder {
  status?: string;
  total?: number;
  missing?: boolean;
}
/** Signed-out /my-orders: orders placed without signing in on this device (fp.guestOrders). */
export function DeviceGuestOrders() {
  const [rows, setRows] = useState<Row[] | null>(null);
  useEffect(() => {
    const list = getGuestOrders();
    setRows(list);
    let stale = false;
    void Promise.all(
      list.map(async (o) => {
        try {
          const res = await fetch(`/api/orders/${encodeURIComponent(o.id)}`, { headers: { 'x-guest-token': o.token }, cache: 'no-store' });
          const data = await res.json();
          return data.success ? { ...o, status: data.order.status as string, total: data.order.pricing?.total ?? data.order.amount } : { ...o, missing: true };
        } catch {
          return o;
        }
      })
    ).then((loaded) => {
      if (!stale) setRows(loaded);
    });
    return () => {
      stale = true;
    };
  }, []);
  return (
    <Card data-testid="device-orders">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg"><Smartphone className="size-5 text-muted-foreground" aria-hidden />Orders on this device</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows === null ? null : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No orders placed without signing in on this device.</p>
        ) : (
          <ul className="divide-y">
            {rows.filter((r) => !r.missing).map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="font-mono text-sm font-semibold">#{r.id}</p>
                  <p className="text-xs text-muted-foreground">
                    {new Date(r.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
                    {typeof r.total === 'number' ? ` · ₹${r.total.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {r.status ? <StatusBadge status={r.status} /> : null}
                  <Button asChild size="sm" variant="outline"><Link href={`/orders/${encodeURIComponent(r.id)}?t=${encodeURIComponent(r.token)}`}>View</Link></Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">Sign in to keep these orders in your account. They are linked automatically.</p>
      </CardContent>
    </Card>
  );
}
