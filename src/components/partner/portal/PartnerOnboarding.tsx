'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import toast from 'react-hot-toast';
import { Loader2 } from 'lucide-react';
import { mergeFoundAddress, type AddressFields } from '@/lib/maps/helpers';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import type { Partner } from './shared';

const PinPicker = dynamic(() => import('@/components/maps/PinPicker'), { ssr: false, loading: () => <Skeleton className="h-[360px] w-full rounded-xl" /> });

/** "Become a partner": shop registration for a signed-in user with no shop yet. */
export function PartnerOnboarding({ onDone, defaultOwnerName = '' }: { onDone: (p: Partner) => void; defaultOwnerName?: string }) {
  const [form, setForm] = useState({ businessName: '', ownerName: defaultOwnerName, phone: '', street: '', line2: '', city: '', state: '', zipCode: '' });
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [autoAddress, setAutoAddress] = useState<Partial<AddressFields>>({});
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  /** Pin dropped or address picked: fill the address fields the user has not typed themselves. */
  const fillAddress = (found: Partial<AddressFields>) => {
    const { fields, auto } = mergeFoundAddress(form, found, autoAddress);
    setForm((f) => ({ ...f, ...fields }));
    setAutoAddress(auto);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!coords) return toast.error('Add your shop’s location first');
    setSaving(true);
    try {
      // Same registration as the partner app (POST /api/partner/register, docs/PAYOUTS.md)
      const res = await fetch('/api/partner/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shopName: form.businessName.trim(),
          ownerName: form.ownerName.trim(),
          phone: form.phone.trim(),
          address: { line1: form.street.trim(), line2: form.line2.trim() || undefined, city: form.city.trim(), state: form.state.trim(), pincode: form.zipCode.trim() },
          location: { lat: coords.lat, lng: coords.lng },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.code === 'already_partner') {
        window.location.reload();
        return;
      }
      if (!res.ok || !data.success || !data.partner) throw new Error(data.error || 'Could not save');
      onDone(data.partner);
      toast.success('Application sent. We’ll email you when it is approved.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle className="text-xl">Set up your shop</CardTitle>
        <CardDescription>Tell customers where you are. FunPrinting reviews new shops before they go live.</CardDescription>
      </CardHeader>
      <form onSubmit={submit}>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="businessName">Shop name</Label>
            <Input id="businessName" required value={form.businessName} onChange={set('businessName')} placeholder="Campus Quick Print" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2"><Label htmlFor="ownerName">Your name</Label><Input id="ownerName" required minLength={2} maxLength={80} value={form.ownerName} onChange={set('ownerName')} /></div>
            <div className="space-y-2"><Label htmlFor="phone">Shop phone</Label><Input id="phone" required type="tel" inputMode="tel" value={form.phone} onChange={set('phone')} placeholder="98765 43210" /></div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="street">Street address</Label>
            <Input id="street" required value={form.street} onChange={set('street')} placeholder="Shop 4, Main Market" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="line2">Landmark / area <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input id="line2" value={form.line2} onChange={set('line2')} />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2"><Label htmlFor="city">City</Label><Input id="city" required value={form.city} onChange={set('city')} /></div>
            <div className="space-y-2"><Label htmlFor="state">State</Label><Input id="state" required value={form.state} onChange={set('state')} /></div>
            <div className="space-y-2"><Label htmlFor="zip">PIN code</Label><Input id="zip" required inputMode="numeric" pattern="[0-9]{6}" value={form.zipCode} onChange={set('zipCode')} /></div>
          </div>
          <div className="space-y-2">
            <Label>Location on the map</Label>
            <p className="text-sm text-muted-foreground">Search your shop’s address, use your location from inside the shop, or drag the pin onto your door. The address fields above fill in from the pin.</p>
            <PinPicker idPrefix="onboarding-pin" value={coords} onChange={setCoords} onAddress={fillAddress} />
          </div>
          <p className="text-sm text-muted-foreground">After you apply, add a UPI ID or bank account for your payouts. You don’t need a Razorpay account.</p>
        </CardContent>
        <CardFooter className="border-t pt-6">
          <Button type="submit" disabled={saving}>{saving ? <Loader2 className="animate-spin" /> : null}Send application</Button>
        </CardFooter>
      </form>
    </Card>
  );
}
