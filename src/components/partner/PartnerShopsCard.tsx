'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Loader2, LocateFixed, MapPin, Pencil, Plus, Power, QrCode, Store } from 'lucide-react';
import { resolveServicesOffered, type ServicesOffered } from '@/lib/catalog';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

/** A shop as GET /api/partner/shops returns it. */
interface PartnerShop {
  _id: string;
  name: string;
  code: string;
  address: { street?: string; city?: string; state?: string; zipCode?: string };
  location: { type: 'Point'; coordinates: [number, number] } | null;
  phone: string | null;
  openHours: string | null;
  isActive: boolean;
  services: Record<string, unknown>;
  effectiveServices: ServicesOffered;
  qrUrl: string;
}

/** Service switches a shop can turn off (only those its business offers are shown). */
const FLAGS: Array<{ path: string; label: string }> = [
  { path: 'printing.enabled', label: 'Printing' },
  { path: 'printing.supportsBlackAndWhite', label: 'Black & white' },
  { path: 'printing.supportsColor', label: 'Colour' },
  { path: 'printing.supportsDoubleSided', label: 'Double-sided' },
  { path: 'binding.enabled', label: 'Binding' },
  { path: 'binding.types.spiral', label: 'Spiral binding' },
  { path: 'binding.types.perfect', label: 'Perfect binding' },
  { path: 'binding.types.staple', label: 'Stapling' },
  { path: 'lamination.enabled', label: 'Lamination' },
  { path: 'plasticFiles.enabled', label: 'Plastic files' },
  { path: 'scanning.enabled', label: 'Scanning' },
  { path: 'photocopying.enabled', label: 'Photocopying' },
  { path: 'photo.passport', label: 'Passport photos' },
  { path: 'photo.idCard', label: 'ID card copies' },
  { path: 'photo.miniPrints', label: 'Mini prints' },
];
const A3 = 'printing.a3';

const get = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o);

/** Shop.services from the switches: only what the shop turns off is stored; the rest follows the business. */
function servicesFrom(on: Record<string, boolean>, offered: ServicesOffered): Record<string, unknown> {
  const out: Record<string, any> = {};
  const set = (path: string, value: unknown) => {
    const keys = path.split('.');
    let o = out;
    for (const k of keys.slice(0, -1)) o = o[k] ??= {};
    o[keys[keys.length - 1]] = value;
  };
  for (const { path } of FLAGS) if (get(offered, path) === true && on[path] === false) set(path, false);
  if (offered.printing.maxPaperSize === 'a3' && on[A3] === false) set('printing.maxPaperSize', 'a4');
  return out;
}

interface Form {
  name: string;
  street: string;
  city: string;
  state: string;
  zipCode: string;
  phone: string;
  openHours: string;
  coords: { lat: number; lng: number } | null;
  on: Record<string, boolean>;
}

function formFor(shop: PartnerShop | null, offered: ServicesOffered): Form {
  const effective = shop?.effectiveServices ?? offered;
  const on: Record<string, boolean> = {};
  for (const { path } of FLAGS) on[path] = get(effective, path) === true;
  on[A3] = effective.printing.maxPaperSize === 'a3';
  const c = shop?.location?.coordinates;
  return {
    name: shop?.name ?? '',
    street: shop?.address.street ?? '',
    city: shop?.address.city ?? '',
    state: shop?.address.state ?? '',
    zipCode: shop?.address.zipCode ?? '',
    phone: shop?.phone ?? '',
    openHours: shop?.openHours ?? '',
    coords: c ? { lat: c[1], lng: c[0] } : null,
    on,
  };
}

async function call(url: string, method: string, body?: unknown) {
  const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) throw new Error(data.error || 'Request failed');
  return data;
}

/**
 * Partner dashboard: the business's shops (places with printers). Each has its own QR
 * poster and service switches; prices are shared by every shop.
 */
export function PartnerShopsCard({ partner }: { partner: { servicesOffered?: unknown; supportedPrinters?: Array<{ isColor?: boolean; paperSizes?: string[] }> } }) {
  const offered = useMemo(() => resolveServicesOffered(partner.servicesOffered, partner.supportedPrinters), [partner.servicesOffered, partner.supportedPrinters]);
  const [shops, setShops] = useState<PartnerShop[] | null>(null);
  const [editing, setEditing] = useState<PartnerShop | 'new' | null>(null);
  const [form, setForm] = useState<Form>(() => formFor(null, offered));
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [deactivate, setDeactivate] = useState<PartnerShop | null>(null);

  const load = useCallback(async () => {
    try {
      setShops((await call('/api/partner/shops', 'GET')).shops);
    } catch (err) {
      setShops([]);
      toast.error(err instanceof Error ? err.message : 'Could not load shops');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const open = (shop: PartnerShop | 'new') => {
    setForm(formFor(shop === 'new' ? null : shop, offered));
    setEditing(shop);
  };
  const set = (k: 'name' | 'street' | 'city' | 'state' | 'zipCode' | 'phone' | 'openHours') => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });

  const locate = () => {
    if (!navigator.geolocation) return toast.error('Your browser can’t share its location. Try another browser.');
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setForm((f) => ({ ...f, coords: { lat: pos.coords.latitude, lng: pos.coords.longitude } }));
        setLocating(false);
      },
      () => {
        setLocating(false);
        toast.error('Allow location access so customers nearby can find this shop.');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    try {
      const body = {
        name: form.name.trim(),
        address: { street: form.street.trim(), city: form.city.trim(), state: form.state.trim(), zipCode: form.zipCode.trim() },
        phone: form.phone.trim() || null,
        openHours: form.openHours.trim() || null,
        location: form.coords ? { type: 'Point', coordinates: [form.coords.lng, form.coords.lat] } : null,
        services: servicesFrom(form.on, offered),
      };
      if (editing === 'new') {
        const { location, phone, openHours, ...rest } = body;
        await call('/api/partner/shops', 'POST', { ...rest, ...(location ? { location } : {}), ...(phone ? { phone } : {}), ...(openHours ? { openHours } : {}) });
      } else {
        await call(`/api/partner/shops/${editing._id}`, 'PATCH', body);
      }
      toast.success(editing === 'new' ? 'Shop added' : 'Shop saved');
      setEditing(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  const setActive = async (shop: PartnerShop, isActive: boolean) => {
    setSaving(true);
    try {
      if (isActive) await call(`/api/partner/shops/${shop._id}`, 'PATCH', { isActive: true });
      else await call(`/api/partner/shops/${shop._id}`, 'DELETE');
      toast.success(isActive ? 'Shop is live again' : 'Shop deactivated');
      setDeactivate(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not change the shop');
    } finally {
      setSaving(false);
    }
  };

  const offeredFlags = FLAGS.filter(({ path }) => get(offered, path) === true);
  const activeCount = shops?.filter((s) => s.isActive).length ?? 0;

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1">
          <CardTitle>Shops</CardTitle>
          <CardDescription>
            Each place with printers is a shop with its own QR poster. Prices are the same at every shop; switch services off where a shop can’t do them. Each Partner app picks its shop and only prints that shop’s orders.
          </CardDescription>
        </div>
        <Button size="sm" onClick={() => open('new')}>
          <Plus />
          Add shop
        </Button>
      </CardHeader>
      <CardContent>
        {shops === null ? (
          <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-20 rounded-xl" />)}</div>
        ) : !shops.length ? (
          <p className="text-sm text-muted-foreground">No shops yet.</p>
        ) : (
          <ul className="space-y-3">
            {shops.map((shop) => {
              const address = [shop.address.street, shop.address.city].filter(Boolean).join(', ');
              return (
                <li key={shop._id} className={cn('rounded-xl border p-4', !shop.isActive && 'bg-muted/40')}>
                  <div className="flex flex-wrap items-start gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                      <Store className="size-4" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-medium">{shop.name}</p>
                        <span className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs tracking-wider" title="Shop code (printed under the QR code)">
                          {shop.code}
                        </span>
                        {!shop.isActive ? <span className="rounded-md bg-warning/10 px-2 py-0.5 text-xs font-medium text-warning">Deactivated</span> : null}
                      </div>
                      <p className="mt-0.5 text-sm text-muted-foreground">{address || 'No address yet'}</p>
                      {!shop.location ? (
                        <p className="mt-0.5 flex items-center gap-1 text-xs text-warning">
                          <MapPin className="size-3" aria-hidden />
                          No map location: customers searching nearby won’t see the distance
                        </p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button asChild variant="outline" size="sm">
                        <a href={`/api/partner/shops/${shop._id}/poster?size=a4`} target="_blank" rel="noopener noreferrer">
                          <QrCode />
                          QR poster
                        </a>
                      </Button>
                      <Button asChild variant="ghost" size="sm">
                        <a href={`/api/partner/shops/${shop._id}/poster?size=a5`} target="_blank" rel="noopener noreferrer">A5</a>
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => open(shop)}>
                        <Pencil />
                        Edit
                      </Button>
                      {shop.isActive ? (
                        <Button variant="ghost" size="sm" disabled={activeCount <= 1} title={activeCount <= 1 ? 'Your only active shop can’t be deactivated' : undefined} onClick={() => setDeactivate(shop)}>
                          <Power />
                          Deactivate
                        </Button>
                      ) : (
                        <Button variant="ghost" size="sm" disabled={saving} onClick={() => setActive(shop, true)}>
                          <Power />
                          Reactivate
                        </Button>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>

      <Dialog open={Boolean(editing)} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing === 'new' ? 'Add a shop' : 'Edit shop'}</DialogTitle>
            <DialogDescription>Customers see the name, address and hours on the shop’s QR page.</DialogDescription>
          </DialogHeader>
          <form onSubmit={save} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="shop-name">Shop name</Label>
              <Input id="shop-name" required maxLength={120} value={form.name} onChange={set('name')} placeholder="North Campus branch" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="shop-street">Street address</Label>
              <Input id="shop-street" value={form.street} onChange={set('street')} />
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-2"><Label htmlFor="shop-city">City</Label><Input id="shop-city" value={form.city} onChange={set('city')} /></div>
              <div className="space-y-2"><Label htmlFor="shop-state">State</Label><Input id="shop-state" value={form.state} onChange={set('state')} /></div>
              <div className="space-y-2"><Label htmlFor="shop-zip">PIN code</Label><Input id="shop-zip" inputMode="numeric" pattern="[0-9]{6}" value={form.zipCode} onChange={set('zipCode')} /></div>
            </div>
            <div className="space-y-2">
              <Label>Location on the map</Label>
              <div className="flex flex-wrap items-center gap-3">
                <Button type="button" variant="outline" size="sm" onClick={locate} disabled={locating}>
                  {locating ? <Loader2 className="animate-spin" /> : <LocateFixed />}
                  {form.coords ? 'Update location' : 'Use my current location'}
                </Button>
                <span className="text-xs text-muted-foreground">
                  {form.coords ? `${form.coords.lat.toFixed(5)}, ${form.coords.lng.toFixed(5)}` : 'Do this from inside the shop.'}
                </span>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="shop-phone">Phone</Label>
                <Input id="shop-phone" type="tel" value={form.phone} onChange={set('phone')} placeholder="+91 98765 43210" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="shop-hours">Open hours <span className="font-normal text-muted-foreground">(optional)</span></Label>
                <Textarea id="shop-hours" rows={2} maxLength={300} value={form.openHours} onChange={set('openHours')} placeholder="Mon–Sat 9 am – 8 pm" />
              </div>
            </div>
            <div className="space-y-2">
              <Label>Services at this shop</Label>
              {offeredFlags.length ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  {[...offeredFlags, ...(offered.printing.maxPaperSize === 'a3' ? [{ path: A3, label: 'A3 paper' }] : [])].map(({ path, label }) => (
                    <label key={path} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm">
                      {label}
                      <Switch checked={form.on[path] !== false} onCheckedChange={(v) => setForm((f) => ({ ...f, on: { ...f.on, [path]: v } }))} />
                    </label>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">Your business offers no services yet. Switch them on in the Partner app.</p>
              )}
              <p className="text-xs text-muted-foreground">Only services your business offers are listed. Prices are set once for all shops in the Partner app.</p>
            </div>
            <DialogFooter>
              <DialogClose asChild><Button type="button" variant="outline">Cancel</Button></DialogClose>
              <Button type="submit" disabled={saving}>{saving ? <Loader2 className="animate-spin" /> : null}{editing === 'new' ? 'Add shop' : 'Save'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(deactivate)} onOpenChange={(o) => !o && setDeactivate(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Deactivate {deactivate?.name}?</DialogTitle>
            <DialogDescription>
              Customers can no longer order from this shop or open its QR page. Orders already placed stay in your list. You can reactivate it later.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Keep it</Button></DialogClose>
            <Button variant="destructive" disabled={saving} onClick={() => deactivate && setActive(deactivate, false)}>
              {saving ? <Loader2 className="animate-spin" /> : null}
              Deactivate
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
