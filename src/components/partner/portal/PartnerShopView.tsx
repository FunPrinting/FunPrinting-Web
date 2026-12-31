'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { Bike, Loader2, Plus, Trash2, Truck } from 'lucide-react';
import { PartnerAiCard } from '@/components/partner/PartnerAiCard';
import { PartnerCodCard } from '@/components/partner/PartnerCodCard';
import { PartnerScheduleCard } from '@/components/partner/PartnerScheduleCard';
import { PartnerShopsCard } from '@/components/partner/PartnerShopsCard';
import type { ScheduleSlotTemplate } from '@/lib/scheduling';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { saveProfile, type Partner } from './shared';

function DeliveryCard({ partner, setPartner }: { partner: Partner; setPartner: (p: Partner) => void }) {
  const d = partner.delivery || {};
  const [courier, setCourier] = useState<boolean>(Boolean(d.courier?.enabled));
  const [self, setSelf] = useState<boolean>(Boolean(d.self?.enabled));
  const [radiusKm, setRadiusKm] = useState(String(d.self?.radiusKm ?? 3));
  const [fee, setFee] = useState(String(d.self?.fee ?? 30));
  const [eta, setEta] = useState(String(d.self?.etaMinutes ?? 120));
  const [saving, setSaving] = useState(false);
  const noAddress = !partner.address?.zipCode || !/^[1-9]\d{5}$/.test(partner.address.zipCode);

  const save = async () => {
    setSaving(true);
    try {
      const p = await saveProfile({
        delivery: {
          courier: { enabled: courier },
          self: { enabled: self, radiusKm: Number(radiusKm), fee: Math.round(Number(fee)), etaMinutes: Math.round(Number(eta)) },
        },
      });
      setPartner(p);
      toast.success('Delivery settings saved');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  const courierState = !d.courier?.enabled
    ? null
    : d.courier.pickupName
      ? { tone: 'text-success', text: 'Ready: couriers collect from your shop address.' }
      : d.courier.lastError
        ? { tone: 'text-destructive', text: `Not ready: ${d.courier.lastError}` }
        : partner.isActive
          ? { tone: 'text-muted-foreground', text: 'Setting up your pickup address…' }
          : { tone: 'text-muted-foreground', text: 'Starts once your shop is approved.' };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Home delivery</CardTitle>
        <CardDescription>Choose how customers can get orders delivered. With both off, customers collect from your shop.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <Label htmlFor="courier-switch" className="flex items-center gap-2"><Truck className="size-4" aria-hidden />Courier pickup from my shop</Label>
            <p className="text-sm text-muted-foreground">A courier collects the parcel from your shop and delivers anywhere in India. The customer pays the courier charge; you get your usual share of the printing.</p>
            {courierState ? <p className={cn('text-sm', courierState.tone)}>{courierState.text}</p> : null}
            {courier && noAddress ? <p className="text-sm text-warning">Add your full shop address with a 6-digit pincode in the Partner app first.</p> : null}
          </div>
          <Switch id="courier-switch" checked={courier} onCheckedChange={setCourier} />
        </div>

        <div className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <Label htmlFor="self-switch" className="flex items-center gap-2"><Bike className="size-4" aria-hidden />I deliver orders myself</Label>
              <p className="text-sm text-muted-foreground">Offered only to customers within your radius. You keep the whole delivery fee. The customer gives you a 4-digit code when you hand over the order.</p>
            </div>
            <Switch id="self-switch" checked={self} onCheckedChange={setSelf} />
          </div>
          {self ? (
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-2">
                <Label htmlFor="radius">Radius (km)</Label>
                <Input id="radius" type="number" inputMode="decimal" min={0.5} max={25} step={0.5} value={radiusKm} onChange={(e) => setRadiusKm(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="fee">Delivery fee (₹)</Label>
                <Input id="fee" type="number" inputMode="numeric" min={0} max={1000} step={1} value={fee} onChange={(e) => setFee(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="eta">Usual time (minutes)</Label>
                <Input id="eta" type="number" inputMode="numeric" min={15} max={1440} step={15} value={eta} onChange={(e) => setEta(e.target.value)} />
              </div>
            </div>
          ) : null}
        </div>
      </CardContent>
      <CardFooter className="border-t pt-6">
        <Button onClick={save} disabled={saving}>{saving ? <Loader2 className="animate-spin" /> : null}Save delivery settings</Button>
      </CardFooter>
    </Card>
  );
}

export function PartnerShopView({ partner, setPartner }: { partner: Partner; setPartner: (p: Partner) => void }) {
  const [phones, setPhones] = useState<string[]>(partner.phoneNumbers || []);
  const [points, setPoints] = useState<any[]>(partner.deliveryPoints || []);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      const p = await saveProfile({ phoneNumbers: phones.map((s) => s.trim()).filter(Boolean), deliveryPoints: points });
      setPartner(p);
      setPhones(p.phoneNumbers || []);
      setPoints(p.deliveryPoints || []);
      toast.success('Shop details saved');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
    <PartnerShopsCard partner={partner} />
    <DeliveryCard partner={partner} setPartner={setPartner} />
    <PartnerCodCard
      partner={partner}
      onSaveCod={async (cod) => {
        const p = await saveProfile({ cod });
        setPartner(p);
      }}
    />
    <PartnerAiCard
      partner={partner}
      onSaveAi={async (aiAssistant) => {
        const p = await saveProfile({ aiAssistant });
        setPartner(p);
      }}
    />
    <PartnerScheduleCard
      partner={partner}
      onSaveSlots={async (scheduleSlots: ScheduleSlotTemplate[]) => {
        const p = await saveProfile({ scheduleSlots });
        setPartner(p);
      }}
    />
    <Card>
      <CardHeader>
        <CardTitle>Contact numbers</CardTitle>
        <CardDescription>Prices, location and delivery points are edited in the Partner app (Shop page).</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <Label>Shop phone numbers</Label>
            <Button type="button" variant="ghost" size="sm" onClick={() => setPhones([...phones, ''])}><Plus />Add</Button>
          </div>
          {phones.length ? phones.map((p, i) => (
            <div key={i} className="flex gap-2">
              <Input type="tel" value={p} onChange={(e) => setPhones(phones.map((x, j) => (j === i ? e.target.value : x)))} placeholder="+91 98765 43210" aria-label={`Phone ${i + 1}`} />
              <Button type="button" variant="ghost" size="icon" onClick={() => setPhones(phones.filter((_, j) => j !== i))} aria-label={`Remove phone ${i + 1}`}><Trash2 /></Button>
            </div>
          )) : <p className="text-sm text-muted-foreground">No phone numbers yet.</p>}
          <p className="text-xs text-muted-foreground">Shown to every customer who orders from you.</p>
        </div>
        {points.length ? (
          <div className="space-y-3">
            <Label>Delivery point numbers</Label>
            {points.map((dp, i) => (
              <div key={i} className="grid items-center gap-2 sm:grid-cols-[1fr_2fr]">
                <span className="text-sm font-medium">{dp.name}</span>
                <Input type="tel" value={dp.contactNumber || ''} onChange={(e) => setPoints(points.map((x, j) => (j === i ? { ...x, contactNumber: e.target.value } : x)))} placeholder="Contact for this point" aria-label={`Contact for ${dp.name}`} />
              </div>
            ))}
            <p className="text-xs text-muted-foreground">Shown only to customers who choose that delivery point.</p>
          </div>
        ) : null}
      </CardContent>
      <CardFooter className="border-t pt-6">
        <Button onClick={save} disabled={saving}>{saving ? <Loader2 className="animate-spin" /> : null}Save</Button>
      </CardFooter>
    </Card>
    </div>
  );
}
