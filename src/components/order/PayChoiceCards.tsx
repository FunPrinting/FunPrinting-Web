'use client';
import { useId, useState } from 'react';
import { Loader2, Lock } from 'lucide-react';
import { discountBadge, formatRupeesShort } from '@/lib/order/discountBadge';
import { guestFormErrors, type GuestDetails } from '@/lib/guest/validation';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
/** GET /api/checkout/quote (amounts in paise). */
export interface CheckoutQuote {
  guest: { subtotal: number; fee: number; total: number };
  signedIn: { subtotal: number; fee: number; total: number; discountPaise: number; percent: number; capped: boolean; eligible: boolean | 'if_new'; reason?: string };
  signedInUser: boolean;
}
/** "₹103" or "₹92.70": like the order summary, paise only when there are any. */
export const rupeesExact = (paise: number) => {
  const r = Math.round(paise) / 100;
  return `₹${r.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(r) ? 0 : 2, maximumFractionDigits: 2 })}`;
};
interface Props {
  quote: CheckoutQuote | null;
  /** Guest total (paise) computed in the browser, used until the quote arrives. */
  fallbackTotal: number | null;
  paying: 'account' | 'guest' | null;
  /** Why paying can't go ahead yet (e.g. choose a pickup slot), or null. */
  problem: string | null;
  onSignIn: () => void;
  onGuestPay: (guest: GuestDetails) => void;
}
/**
 * Step 4 for signed-out customers: sign in and pay (first-order discount), or pay
 * without signing in (name and phone). Totals include the processing fee.
 */
export function PayChoiceCards({ quote, fallbackTotal, paying, problem, onSignIn, onGuestPay }: Props) {
  const ids = useId();
  const [guestOpen, setGuestOpen] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', email: '' });
  const [errors, setErrors] = useState<Partial<Record<'name' | 'phone' | 'email', string>>>({});
  const guestTotal = quote?.guest.total ?? fallbackTotal;
  const offer = quote?.signedIn;
  const discount = offer && offer.eligible !== false ? offer.discountPaise : 0;
  const signedTotal = offer ? (discount > 0 ? offer.total : quote!.guest.total) : fallbackTotal;
  const badge = offer && discount > 0 ? discountBadge(discount, offer.percent, offer.capped) : null;
  const capText = formatRupeesShort(3000);
  const submitGuest = (e: React.FormEvent) => {
    e.preventDefault();
    const found = guestFormErrors(form);
    setErrors(found);
    if (Object.keys(found).length) {
      const first = (['name', 'phone', 'email'] as const).find((k) => found[k]);
      if (first) document.getElementById(`${ids}-${first}`)?.focus();
      return;
    }
    onGuestPay({ name: form.name.trim().replace(/\s+/g, ' '), phone: form.phone, email: form.email.trim() ? form.email.trim().toLowerCase() : undefined });
  };
  const price = (paise: number | null) => (paise === null ? '…' : rupeesExact(paise));
  const busy = paying !== null;
  return (
    <div className="space-y-3" id="pay-options" data-testid="pay-options">
      <div className="grid gap-3 lg:grid-cols-2" role="group" aria-label="How to pay">
        {/* Sign in and pay */}
        <div className="flex flex-col rounded-xl border border-primary/40 bg-primary/5 p-4" data-testid="pay-signin-card">
          <div className="flex items-start justify-between gap-2">
            <h4 className="font-semibold">Sign in and pay</h4>
            {badge ? <span className="shrink-0 rounded-full bg-emerald-600 px-2.5 py-0.5 text-xs font-semibold text-white" data-testid="discount-badge">{badge}</span> : null}
          </div>
          <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
            <span className="text-2xl font-semibold tabular-nums" data-testid="signin-total">{price(signedTotal)}</span>
            {discount > 0 && quote ? (
              <s className="text-sm tabular-nums text-muted-foreground" data-testid="signin-full-total" aria-label={`was ${rupeesExact(quote.guest.total)}`}>{rupeesExact(quote.guest.total)}</s>
            ) : null}
          </p>
          <p className="mt-1 flex-1 text-sm text-muted-foreground">
            {discount > 0 && offer ? `${offer.percent}% off your first order, up to ${capText}. ` : ''}Track orders, chat with the shop, cash on pickup.
          </p>
          <Button size="lg" className="mt-3 h-11 w-full" onClick={onSignIn} disabled={busy} aria-label={`Sign in and pay ${price(signedTotal)}`}>
            {paying === 'account' ? <Loader2 className="animate-spin" /> : <Lock />}Sign in and pay {price(signedTotal)}
          </Button>
        </div>
        {/* Pay without signing in */}
        <div className="flex flex-col rounded-xl border bg-background p-4" data-testid="pay-guest-card">
          <h4 className="font-semibold">Pay without signing in</h4>
          <p className="mt-2 text-2xl font-semibold tabular-nums" data-testid="guest-total">{price(guestTotal)}</p>
          <p className="mt-1 flex-1 text-sm text-muted-foreground">Name and phone so the shop knows it’s you at pickup.</p>
          {!guestOpen ? (
            <Button size="lg" variant="outline" className="mt-3 h-11 w-full" onClick={() => setGuestOpen(true)} disabled={busy} aria-expanded={false} aria-controls={`${ids}-form`}>
              Pay {price(guestTotal)}
            </Button>
          ) : (
            <form id={`${ids}-form`} className="mt-3 space-y-3" onSubmit={submitGuest} noValidate data-testid="guest-form">
              <div className="space-y-1.5">
                <Label htmlFor={`${ids}-name`}>Your name</Label>
                <Input id={`${ids}-name`} autoComplete="name" value={form.name} onChange={(e) => { setForm((f) => ({ ...f, name: e.target.value })); setErrors((x) => ({ ...x, name: undefined })); }} aria-invalid={Boolean(errors.name)} aria-describedby={errors.name ? `${ids}-name-err` : undefined} maxLength={80} />
                {errors.name ? <p id={`${ids}-name-err`} className="text-xs text-destructive">{errors.name}</p> : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${ids}-phone`}>Mobile number</Label>
                <Input id={`${ids}-phone`} type="tel" inputMode="tel" autoComplete="tel" placeholder="98765 43210" value={form.phone} onChange={(e) => { setForm((f) => ({ ...f, phone: e.target.value })); setErrors((x) => ({ ...x, phone: undefined })); }} aria-invalid={Boolean(errors.phone)} aria-describedby={errors.phone ? `${ids}-phone-err` : undefined} maxLength={20} />
                {errors.phone ? <p id={`${ids}-phone-err`} className="text-xs text-destructive">{errors.phone}</p> : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${ids}-email`}>Email for the receipt <span className="font-normal text-muted-foreground">(optional)</span></Label>
                <Input id={`${ids}-email`} type="email" autoComplete="email" value={form.email} onChange={(e) => { setForm((f) => ({ ...f, email: e.target.value })); setErrors((x) => ({ ...x, email: undefined })); }} aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? `${ids}-email-err` : undefined} maxLength={200} />
                {errors.email ? <p id={`${ids}-email-err`} className="text-xs text-destructive">{errors.email}</p> : null}
              </div>
              <p className="text-xs text-muted-foreground">The shop sees your name and phone. We keep a private link to this order on this device.</p>
              <Button type="submit" size="lg" variant="outline" className="h-11 w-full" disabled={busy || Boolean(problem)}>
                {paying === 'guest' ? <Loader2 className="animate-spin" /> : <Lock />}Pay {price(guestTotal)}
              </Button>
            </form>
          )}
        </div>
      </div>
      {problem ? <p className="text-center text-xs text-muted-foreground">{problem}</p> : null}
      <p className={cn('text-[13px] text-muted-foreground')}>Cash on pickup needs sign-in.</p>
    </div>
  );
}
