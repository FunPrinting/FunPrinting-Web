'use client';

import { useState } from 'react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { AlertTriangle, Banknote, Bike, Building2, Check, Clock, Loader2, Printer, RefreshCw, RotateCcw, Truck, UserX, X } from 'lucide-react';
import { statusInfo } from '@/lib/orderStatus';
import { isCodNoShowAllowed } from '@/lib/cod';
import { fulfilmentOf, nextPartnerStatuses, PARTNER_STATUS_LABEL } from '@/lib/partnerOrderTransitions';
import { orderPartnerShare } from '@/lib/payments/money';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { isProblem, rupees, TONE, type PartnerOrder } from './shared';

export function PartnerOrdersView({ orders, setOrders, reload, loading }: { orders: PartnerOrder[]; setOrders: (o: PartnerOrder[]) => void; reload: () => void; loading: boolean }) {
  const [decline, setDecline] = useState<PartnerOrder | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const [handover, setHandover] = useState<PartnerOrder | null>(null);
  const [cashConfirm, setCashConfirm] = useState<PartnerOrder | null>(null);
  const [noShowTarget, setNoShowTarget] = useState<PartnerOrder | null>(null);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [cancelTarget, setCancelTarget] = useState<PartnerOrder | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [reprintTarget, setReprintTarget] = useState<PartnerOrder | null>(null);
  const problems = orders.filter((o) => isProblem(o.job) && !['cancelled', 'refunded'].includes(o.status));
  const toApproveCod = orders.filter((o) => o.paymentMethod === 'cod' && o.status === 'pending_cod_approval');
  const toAccept = orders.filter((o) => o.job?.status === 'pending_acceptance');
  const shown = filter === 'all' ? orders : orders.filter((o) => !['completed', 'delivered', 'cancelled', 'refunded', 'pending_payment'].includes(o.status));

  const codAction = async (order: PartnerOrder, action: 'approve' | 'decline' | 'no_show' | 'mark_collected', why?: string) => {
    setBusy(order.orderId);
    const res = await fetch(`/api/partner/orders/${encodeURIComponent(order.orderId)}/cod`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(why ? { action, reason: why } : { action }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok || !data.success) return toast.error(data.error || `Could not ${action} COD order`);
    toast.success(
      action === 'approve'
        ? `COD #${order.orderId} approved and queued to print!`
        : action === 'no_show'
          ? `Order #${order.orderId} marked No-Show. Future COD disabled for customer.`
          : action === 'mark_collected'
            ? `Cash collected & order #${order.orderId} completed.`
            : `COD request #${order.orderId} declined.`
    );
    reload();
  };

  const jobAction = async (order: PartnerOrder, action: 'accept' | 'reject', why?: string) => {
    setBusy(order.orderId);
    const res = await fetch(`/api/partner/v1/jobs/${encodeURIComponent(order.job.jobId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(action === 'reject' ? { action, reason: why || undefined } : { action }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) return toast.error(data.error || `Could not ${action} the order`);
    toast.success(action === 'accept' ? 'Order accepted. It goes to your print queue.' : 'Order declined. The customer is refunded.');
    setOrders(orders.map((o) => (o.orderId === order.orderId ? { ...o, status: action === 'reject' ? 'cancelled' : o.status, job: { ...o.job, status: action === 'accept' ? 'queued' : 'cancelled' } } : o)));
  };

  /** Shop order control: retry / print again / cancel / dismiss (same route as the apps). */
  const controlAction = async (order: PartnerOrder, action: 'retry' | 'reprint' | 'cancel' | 'dismiss_attention', why?: string) => {
    setBusy(order.orderId);
    const res = await fetch(`/api/partner/v1/jobs/${encodeURIComponent(order.job.jobId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(why ? { action, reason: why } : { action }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok || !data.success) return toast.error(data.error || 'That didn’t work. Reload and try again.');
    toast.success(
      action === 'retry'
        ? `Order #${order.orderId} sent to your printer again.`
        : action === 'reprint'
          ? `Order #${order.orderId} queued to print again.`
          : action === 'cancel'
            ? data.refundId || data.refundPending ? `Order #${order.orderId} cancelled. The customer is refunded.` : `Order #${order.orderId} cancelled.`
            : 'Marked as handled.'
    );
    reload();
  };

  const move = async (order: PartnerOrder, status: string, handoverCode?: string, cashCollected?: boolean) => {
    // Shop delivery: ask for the customer's code first
    if (status === 'delivered' && fulfilmentOf(order) === 'shop' && handoverCode === undefined) {
      setCode('');
      setCodeError('');
      setHandover(order);
      return;
    }
    // Unpaid COD pickup: the shop must confirm the cash was received
    if (status === 'completed' && order.paymentMethod === 'cod' && order.paymentStatus !== 'completed' && !cashCollected) {
      setCashConfirm(order);
      return;
    }
    setBusy(order.orderId);
    const payload: Record<string, unknown> = { status };
    if (handoverCode !== undefined) payload.code = handoverCode;
    if (cashCollected) payload.cashCollected = true;
    const res = await fetch(`/api/partner/orders/${encodeURIComponent(order.orderId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) {
      if (handoverCode !== undefined) return setCodeError(data.error || 'Could not check the code');
      return toast.error(data.error || 'Could not update the order');
    }
    setHandover(null);
    setCashConfirm(null);
    if (status === 'delivered') toast.success(`Order #${order.orderId} delivered`);
    if (status === 'completed' && cashCollected) toast.success(`Cash collected for order #${order.orderId}`);
    setOrders(orders.map((o) => (o.orderId === order.orderId ? (data.order ? { ...data.order, job: o.job } : { ...o, status }) : o)));
  };

  const bookCourier = async (order: PartnerOrder) => {
    setBusy(order.orderId);
    const res = await fetch(`/api/partner/orders/${encodeURIComponent(order.orderId)}/ship`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) return toast.error(data.error || 'Could not book the courier');
    toast.success(`Courier booked: ${data.courierName}. Keep the parcel ready for pickup (AWB ${data.awbCode}).`);
    setOrders(orders.map((o) => (o.orderId === order.orderId ? (data.order ? { ...data.order, job: o.job } : o) : o)));
  };

  return (
    <div className="space-y-6">
      {toApproveCod.length ? (
        <Card className="border-warning/50 bg-warning/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Banknote className="size-5 text-warning" aria-hidden />Cash on Pickup awaiting chat approval</CardTitle>
            <CardDescription>Confirm with the customer in <Link href="/partner/messages" className="font-medium text-foreground underline underline-offset-2">Messages</Link> before clicking Approve &amp; Print so paper &amp; ink are never wasted.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {toApproveCod.map((o) => (
              <div key={o.orderId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background p-3">
                <div className="min-w-0">
                  <p className="font-mono text-sm font-semibold">#{o.orderId} · Cash ₹{Number(o.amount || 0).toLocaleString('en-IN')}</p>
                  <p className="truncate text-sm text-muted-foreground">
                    {o.customerInfo?.name || 'Customer'} ({o.customerInfo?.phone || 'no phone'}) · {o.originalFileName || o.originalFileNames?.[0] || 'Document'}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => codAction(o, 'decline')} disabled={busy === o.orderId}><X />Decline</Button>
                  <Button size="sm" onClick={() => codAction(o, 'approve')} disabled={busy === o.orderId}>{busy === o.orderId ? <Loader2 className="animate-spin" /> : <Check />}Approve &amp; Print</Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {problems.length ? (
        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><AlertTriangle className="size-5 text-destructive" aria-hidden />Problems</CardTitle>
            <CardDescription>Prints that failed or stopped. Check the printer, then send them again, or cancel and refund the customer.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {problems.map((o) => {
              const printed = o.job.status === 'printed';
              const stuck = ['claimed', 'printing'].includes(o.job.status);
              return (
                <div key={o.orderId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                  <div className="min-w-0">
                    <p className="font-mono text-sm font-semibold">#{o.orderId}</p>
                    <p className="truncate text-sm text-muted-foreground">
                      {o.originalFileName || o.originalFileNames?.[0] || 'Document'} · {o.job.status === 'failed' ? `Failed${o.job.failureCount > 1 ? ` ${o.job.failureCount} times` : ''}` : stuck ? 'The device stopped reporting' : 'Needs a look'}
                    </p>
                    {o.job.lastError || o.job.needsAttention ? (
                      <p className="truncate text-xs text-destructive">{o.job.lastError || o.job.needsAttention}</p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {o.job.needsAttention ? (
                      <Button variant="ghost" size="sm" onClick={() => controlAction(o, 'dismiss_attention')} disabled={busy === o.orderId}><Check />Handled</Button>
                    ) : null}
                    {printed ? null : (
                      <Button variant="outline" size="sm" onClick={() => { setCancelReason(''); setCancelTarget(o); }} disabled={busy === o.orderId}><X />Cancel &amp; refund</Button>
                    )}
                    {printed ? (
                      <Button size="sm" onClick={() => setReprintTarget(o)} disabled={busy === o.orderId}><Printer />Print again</Button>
                    ) : (
                      <Button size="sm" onClick={() => controlAction(o, 'retry')} disabled={busy === o.orderId}>{busy === o.orderId ? <Loader2 className="animate-spin" /> : <RotateCcw />}Retry</Button>
                    )}
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      ) : null}

      {toAccept.length ? (
        <Card className="border-warning/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Clock className="size-5 text-warning" aria-hidden />Waiting for your OK</CardTitle>
            <CardDescription>Accept within 10 minutes, or the customer is offered a refund. Orders not accepted in 24 hours are refunded.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {toAccept.map((o) => (
              <div key={o.orderId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                <div className="min-w-0">
                  <p className="font-mono text-sm font-semibold">#{o.orderId}</p>
                  <p className="truncate text-sm text-muted-foreground">{o.originalFileName || o.originalFileNames?.[0] || 'Document'} · {rupees(orderPartnerShare(o))} to you</p>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => { setReason(''); setDecline(o); }} disabled={busy === o.orderId}><X />Decline</Button>
                  <Button size="sm" onClick={() => jobAction(o, 'accept')} disabled={busy === o.orderId}>{busy === o.orderId ? <Loader2 className="animate-spin" /> : <Check />}Accept</Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
          <CardTitle>Orders</CardTitle>
          <div className="flex items-center gap-2">
            <Tabs value={filter} onValueChange={(v) => setFilter(v as 'open' | 'all')}>
              <TabsList><TabsTrigger value="open">Open</TabsTrigger><TabsTrigger value="all">All</TabsTrigger></TabsList>
            </Tabs>
            <Button variant="outline" size="icon" onClick={reload} aria-label="Refresh orders"><RefreshCw className={cn(loading && 'animate-spin')} /></Button>
          </div>
        </CardHeader>
        <CardContent className="px-0">
          {shown.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-6">Order</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Document</TableHead>
                  <TableHead>Delivery</TableHead>
                  <TableHead className="text-right">Your share</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="pr-6">Move to</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((o) => {
                  const info = statusInfo(o.job?.status === 'pending_acceptance' ? 'paid' : o.status);
                  const next = o.job?.status === 'pending_acceptance' ? [] : nextPartnerStatuses(o);
                  const how = fulfilmentOf(o);
                  const canBook = how === 'courier' && o.status === 'printed' && !o.shiprocket?.awbCode;
                  return (
                    <TableRow key={o.orderId}>
                      <TableCell className="pl-6 font-mono text-xs">{o.orderId}</TableCell>
                      <TableCell className="text-muted-foreground">{new Date(o.createdAt).toLocaleDateString('en-IN')}</TableCell>
                      <TableCell className="max-w-56">
                        <span className="block truncate">{o.originalFileName || o.originalFileNames?.[0] || 'Document'}</span>
                        {o.job?.printedBy ? (
                          <span className="block truncate text-xs text-muted-foreground">
                            Printed on {[o.job.printedBy.deviceName, o.job.printedBy.printer].filter(Boolean).join(' · ') || 'a shop device'}
                          </span>
                        ) : o.job?.printer && ['claimed', 'printing'].includes(o.job.status) ? (
                          <span className="block truncate text-xs text-muted-foreground">Printing on {o.job.printer}</span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-sm">
                        <span className="flex items-center gap-1.5 text-muted-foreground">
                          {how === 'shop' ? <Bike className="size-4" aria-hidden /> : how === 'courier' ? <Truck className="size-4" aria-hidden /> : <Building2 className="size-4" aria-hidden />}
                          {how === 'shop' ? `You deliver${o.deliveryOption?.distance ? ` · ${o.deliveryOption.distance} km` : ''}` : how === 'courier' ? (o.shiprocket?.awbCode ? `Courier · ${o.shiprocket.courierName || 'booked'}` : 'Courier') : o.deliveryOption?.partnerDeliveryPoint ? `Point: ${o.deliveryOption.partnerDeliveryPoint}` : 'Pickup'}
                        </span>
                        {o.deliveryOption?.scheduledSlot?.date ? (
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            {new Date(`${o.deliveryOption.scheduledSlot.date}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })} · {o.deliveryOption.scheduledSlot.label}
                          </span>
                        ) : null}
                        {o.guestPickup ? (
                          <span className="mt-0.5 block text-xs text-muted-foreground" title={o.guestPickup.hint}>
                            Guest: {o.guestPickup.name} · {o.guestPickup.phone} · pickup code <span className="font-mono font-semibold text-foreground">{o.guestPickup.code}</span> (or check the name)
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <span>{o.paymentMethod === 'cod' ? rupees(o.amount) : rupees(orderPartnerShare(o))}</span>
                        {o.paymentMethod === 'cod' ? (
                          <span className="block text-[10px] text-warning font-medium">
                            {o.paymentStatus === 'completed' ? 'Cash collected' : 'Cash COD'}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <span className={cn('rounded-full px-2.5 py-0.5 text-xs font-medium', TONE[info.tone])}>
                          {o.job?.status === 'pending_acceptance' ? 'Needs your OK' : info.label}
                        </span>
                      </TableCell>
                      <TableCell className="pr-6">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {canBook ? (
                            <Button size="sm" variant="outline" onClick={() => bookCourier(o)} disabled={busy === o.orderId}>
                              {busy === o.orderId ? <Loader2 className="animate-spin" /> : <Truck />}Book courier
                            </Button>
                          ) : next.length === 1 ? (
                            <Button size="sm" variant="outline" onClick={() => move(o, next[0])} disabled={busy === o.orderId}>
                              {busy === o.orderId ? <Loader2 className="animate-spin" /> : null}{PARTNER_STATUS_LABEL[next[0]] || next[0]}
                            </Button>
                          ) : next.length ? (
                            <Select onValueChange={(v) => move(o, v)} disabled={busy === o.orderId}>
                              <SelectTrigger size="sm" className="w-40" aria-label={`Move order ${o.orderId}`}><SelectValue placeholder="Move to…" /></SelectTrigger>
                              <SelectContent>{next.map((s) => <SelectItem key={s} value={s}>{PARTNER_STATUS_LABEL[s] || s}</SelectItem>)}</SelectContent>
                            </Select>
                          ) : <span className="text-xs text-muted-foreground">—</span>}
                          {o.job?.status === 'printed' && !['cancelled', 'refunded'].includes(o.status) ? (
                            <Button size="sm" variant="ghost" onClick={() => setReprintTarget(o)} disabled={busy === o.orderId} title="Send this order to your printer again">
                              <Printer className="size-3.5" />Print again
                            </Button>
                          ) : null}
                          {isCodNoShowAllowed(o) ? (
                            <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => setNoShowTarget(o)} disabled={busy === o.orderId} title="Mark customer no-show & block future COD">
                              <UserX className="size-3.5" />No-show
                            </Button>
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          ) : (
            <p className="px-6 py-10 text-center text-sm text-muted-foreground">No {filter === 'open' ? 'open ' : ''}orders. Stay online to receive orders.</p>
          )}
        </CardContent>
      </Card>

      <Dialog open={Boolean(decline)} onOpenChange={(o) => !o && setDecline(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Decline order #{decline?.orderId}?</DialogTitle>
            <DialogDescription>The customer is refunded straight away.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="reason">Reason (optional, for your records)</Label>
            <Input id="reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="e.g. Out of colour ink today" />
          </div>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Keep order</Button></DialogClose>
            <Button variant="destructive" onClick={async () => { const o = decline; setDecline(null); if (o) await jobAction(o, 'reject', reason.trim()); }}>Decline order</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(cancelTarget)} onOpenChange={(o) => !o && setCancelTarget(null)}>
        <DialogContent>
          <form onSubmit={async (e) => { e.preventDefault(); const o = cancelTarget; if (!o || cancelReason.trim().length < 3) return; setCancelTarget(null); await controlAction(o, 'cancel', cancelReason.trim()); }}>
            <DialogHeader>
              <DialogTitle>Cancel order #{cancelTarget?.orderId}?</DialogTitle>
              <DialogDescription>
                {cancelTarget?.paymentMethod === 'cod' ? 'The order is cancelled. No cash has to be returned unless you collected it.' : 'The customer is refunded in full and sees your reason.'} This can’t be undone.
              </DialogDescription>
            </DialogHeader>
            <div className="my-4 space-y-2">
              <Label htmlFor="cancel-reason">Reason (shown to the customer)</Label>
              <Input id="cancel-reason" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} minLength={3} maxLength={200} required placeholder="e.g. Printer broken, can’t print today" autoFocus />
            </div>
            <DialogFooter>
              <DialogClose asChild><Button type="button" variant="outline">Keep order</Button></DialogClose>
              <Button type="submit" variant="destructive" disabled={cancelReason.trim().length < 3}>Cancel &amp; refund</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(reprintTarget)} onOpenChange={(o) => !o && setReprintTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Print order #{reprintTarget?.orderId} again?</DialogTitle>
            <DialogDescription>
              It goes back to your print queue and prints once more. Every reprint is logged{reprintTarget?.job?.reprintCount ? ` (printed again ${reprintTarget.job.reprintCount} time${reprintTarget.job.reprintCount === 1 ? '' : 's'} so far)` : ''}.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
            <Button onClick={async () => { const o = reprintTarget; setReprintTarget(null); if (o) await controlAction(o, 'reprint'); }}><Printer />Print again</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(handover)} onOpenChange={(o) => !o && setHandover(null)}>
        <DialogContent>
          <form onSubmit={(e) => { e.preventDefault(); if (handover) move(handover, 'delivered', code); }}>
            <DialogHeader>
              <DialogTitle>Delivered order #{handover?.orderId}?</DialogTitle>
              <DialogDescription>Ask the customer for the 4-digit delivery code shown in their order.</DialogDescription>
            </DialogHeader>
            <div className="my-4 space-y-2">
              <Label htmlFor="handover-code">Delivery code</Label>
              <Input id="handover-code" value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, '').slice(0, 4)); setCodeError(''); }} inputMode="numeric" autoComplete="one-time-code" maxLength={4} placeholder="0000" className="h-12 w-36 text-center font-mono text-2xl tracking-[0.4em]" aria-invalid={Boolean(codeError)} aria-describedby={codeError ? 'handover-error' : undefined} autoFocus />
              {codeError ? <p id="handover-error" className="text-sm text-destructive">{codeError}</p> : null}
            </div>
            <DialogFooter>
              <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
              <Button type="submit" disabled={code.length !== 4 || busy === handover?.orderId}>{busy === handover?.orderId ? <Loader2 className="animate-spin" /> : <Check />}Confirm delivery</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(cashConfirm)} onOpenChange={(o) => !o && setCashConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm cash payment for #{cashConfirm?.orderId}</DialogTitle>
            <DialogDescription>
              Take {rupees(cashConfirm?.amount || 0)} in cash from the customer, then confirm below. The order is only marked paid and collected once you confirm.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
            <Button onClick={() => cashConfirm && move(cashConfirm, 'completed', undefined, true)} disabled={busy === cashConfirm?.orderId}>
              {busy === cashConfirm?.orderId ? <Loader2 className="animate-spin" /> : <Banknote />}
              Cash received ({rupees(cashConfirm?.amount || 0)})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(noShowTarget)} onOpenChange={(o) => !o && setNoShowTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark #{noShowTarget?.orderId} as No-Show?</DialogTitle>
            <DialogDescription>
              This cancels the COD order and automatically disables Cash on Pickup for this customer account so unpaid orders don’t repeat.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
            <Button variant="destructive" onClick={async () => { const o = noShowTarget; setNoShowTarget(null); if (o) await codAction(o, 'no_show'); }}>
              Mark No-Show &amp; Block COD
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
