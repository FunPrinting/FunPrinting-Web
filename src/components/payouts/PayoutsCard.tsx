'use client';
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Loader2, Wallet } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

interface Payout {
  method: 'upi' | 'bank_account';
  display: string;
  beneficiaryName: string;
  status: 'pending' | 'active' | 'failed';
  failureReason?: string;
  updatedAt: string;
}

export type PayoutOwner = 'partner' | 'creator';
const COPY: Record<PayoutOwner, { endpoint: string; description: string; activeText: string }> = {
  partner: {
    endpoint: '/api/partner/payout',
    description: 'Where your share of each order is paid. You don’t need a Razorpay account: add a UPI ID or a bank account.',
    activeText: 'Your share is paid here after each order prints.',
  },
  creator: {
    endpoint: '/api/creator/payout',
    description: 'Where your share of each template sale is paid. You don’t need a Razorpay account: add a UPI ID or a bank account. Without one, we pay you by hand.',
    activeText: 'Your share of each sale is paid here once the buyer’s document is made.',
  },
};
const STATUS: Record<Payout['status'], { label: string; text?: string }> = {
  active: { label: 'Active' },
  pending: { label: 'Checking', text: 'Razorpay is verifying this account (bank accounts take up to a day).' },
  failed: { label: 'Failed', text: 'This account could not be verified. Enter it again or use another one.' },
};
/**
 * Payouts (docs/PAYOUTS.md): the shop (owner 'partner') or template creator (owner 'creator')
 * enters a UPI ID or bank account; the server creates the Razorpay linked account. Only the
 * masked account is ever shown back.
 * `readOnly` (shop team members, docs/PARTNER_TEAM.md): show the masked account, no form.
 */
export function PayoutsCard({ owner, readOnly = false }: { owner: PayoutOwner; readOnly?: boolean }) {
  const copy = COPY[owner];
  const [payout, setPayout] = useState<Payout | null | undefined>(undefined);
  // Creators: Razorpay needs a phone number; asked for only when the account has none
  const [needsPhone, setNeedsPhone] = useState(false);
  const [phone, setPhone] = useState('');
  const [editing, setEditing] = useState(false);
  const [method, setMethod] = useState<'upi' | 'bank_account'>('upi');
  const [form, setForm] = useState({ vpa: '', accountNumber: '', confirmAccountNumber: '', ifsc: '', beneficiaryName: '' });
  const [error, setError] = useState<{ field?: string; error: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(copy.endpoint, { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not load payouts');
      setPayout(data.payout ?? null);
      setNeedsPhone(owner === 'creator' && data.hasPhone === false);
    } catch {
      setPayout(null);
    }
  }, [copy.endpoint, owner]);
  useEffect(() => {
    void load();
  }, [load]);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const details =
      method === 'upi'
        ? { method, vpa: form.vpa.trim(), beneficiaryName: form.beneficiaryName.trim() }
        : { method, accountNumber: form.accountNumber.trim(), confirmAccountNumber: form.confirmAccountNumber.trim(), ifsc: form.ifsc.trim().toUpperCase(), beneficiaryName: form.beneficiaryName.trim() };
    const body = needsPhone ? { ...details, phone: phone.trim() } : details;
    try {
      const res = await fetch(copy.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError({ field: data.field, error: data.error || (data.code === 'payouts_unavailable' ? 'Payouts can’t be set up right now. Please try again later.' : 'Could not save') });
        return;
      }
      setPayout(data.payout);
      setEditing(false);
      if (needsPhone) setNeedsPhone(false);
      // Never keep the full account number in memory longer than needed
      setForm({ vpa: '', accountNumber: '', confirmAccountNumber: '', ifsc: '', beneficiaryName: '' });
      toast.success('Payout account saved');
    } finally {
      setSaving(false);
    }
  };

  const invalid = (f: string) => (error?.field === f ? true : undefined);
  const showForm = !readOnly && (editing || payout === null);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Wallet className="size-5" aria-hidden />Payouts</CardTitle>
        <CardDescription>{copy.description}</CardDescription>
      </CardHeader>
      {payout === undefined ? (
        <CardContent><Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Loading payouts" /></CardContent>
      ) : null}
      {payout && !editing ? (
        <>
          <CardContent className="space-y-1">
            <p className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted-foreground">{payout.method === 'upi' ? 'UPI' : 'Bank account'}</span>
              <span className="font-mono">{payout.display}</span>
              <Badge variant={payout.status === 'active' ? 'secondary' : 'outline'} className={payout.status === 'failed' ? 'text-destructive' : undefined}>{STATUS[payout.status].label}</Badge>
            </p>
            <p className="text-sm">{payout.beneficiaryName}</p>
            <p className="text-sm text-muted-foreground">{STATUS[payout.status].text ?? copy.activeText}</p>
            {payout.failureReason ? <p className="text-sm text-destructive">{payout.failureReason}</p> : null}
          </CardContent>
          {readOnly ? null : (
            <CardFooter className="border-t pt-6">
              <Button variant="outline" onClick={() => setEditing(true)}>Change payout account</Button>
            </CardFooter>
          )}
        </>
      ) : null}
      {readOnly && payout === null ? (
        <CardContent><p className="text-sm text-muted-foreground">No payout account yet.</p></CardContent>
      ) : null}
      {readOnly && payout !== undefined ? (
        <CardFooter className="border-t pt-6"><p className="text-sm text-muted-foreground">Only the owner can change the payout account.</p></CardFooter>
      ) : null}
      {showForm && payout !== undefined ? (
        <form onSubmit={submit} autoComplete="off">
          <CardContent className="space-y-4">
            <Tabs value={method} onValueChange={(v) => { setMethod(v as 'upi' | 'bank_account'); setError(null); }}>
              <TabsList aria-label="Payout method">
                <TabsTrigger value="upi">UPI ID</TabsTrigger>
                <TabsTrigger value="bank_account">Bank account</TabsTrigger>
              </TabsList>
            </Tabs>
            {method === 'upi' ? (
              <div className="space-y-2">
                <Label htmlFor="payout-vpa">UPI ID</Label>
                <Input id="payout-vpa" required value={form.vpa} onChange={set('vpa')} placeholder="yourname@okaxis" aria-invalid={invalid('vpa')} />
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="payout-acc">Account number</Label>
                  <Input id="payout-acc" required inputMode="numeric" pattern="[0-9]{9,18}" value={form.accountNumber} onChange={set('accountNumber')} aria-invalid={invalid('accountNumber')} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="payout-acc2">Account number again</Label>
                  <Input id="payout-acc2" required inputMode="numeric" pattern="[0-9]{9,18}" value={form.confirmAccountNumber} onChange={set('confirmAccountNumber')} onPaste={(e) => e.preventDefault()} aria-invalid={invalid('confirmAccountNumber')} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="payout-ifsc">IFSC</Label>
                  <Input id="payout-ifsc" required value={form.ifsc} onChange={set('ifsc')} placeholder="HDFC0001234" className="uppercase" aria-invalid={invalid('ifsc')} />
                </div>
              </div>
            )}
            {needsPhone ? (
              <div className="space-y-2">
                <Label htmlFor="payout-phone">Mobile number</Label>
                <Input id="payout-phone" required type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210" aria-invalid={invalid('phone')} />
                <p className="text-xs text-muted-foreground">Razorpay needs one for your payout account. It is saved to your profile.</p>
              </div>
            ) : null}
            <div className="space-y-2">
              <Label htmlFor="payout-name">Account holder’s name</Label>
              <Input id="payout-name" required value={form.beneficiaryName} onChange={set('beneficiaryName')} placeholder="As on the bank account" aria-invalid={invalid('beneficiaryName')} />
            </div>
            {error ? <p className="text-sm text-destructive" role="alert">{error.error}</p> : null}
            <p className="text-xs text-muted-foreground">We send these details to Razorpay to verify them and keep only the last digits.</p>
          </CardContent>
          <CardFooter className="gap-2 border-t pt-6">
            <Button type="submit" disabled={saving}>{saving ? <Loader2 className="animate-spin" /> : null}Save payout account</Button>
            {payout ? <Button type="button" variant="outline" onClick={() => { setEditing(false); setError(null); }}>Cancel</Button> : null}
          </CardFooter>
        </form>
      ) : null}
    </Card>
  );
}
