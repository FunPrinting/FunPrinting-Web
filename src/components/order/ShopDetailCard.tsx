'use client';
import { useEffect, useRef } from 'react';
import { Bike, Building2, Check, MapPin, Phone, Store, Truck, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { GetThere } from '@/components/maps/GetThere';
import { resolveServicesOffered } from '@/lib/catalog';
import { cn } from '@/lib/utils';
import type { PickupLocationItem } from './ShopPicker';

const FALLBACK = { perPageBW: 2, perPageColor: 5, binding: 30 };

/** The rates a location shows (A4 single-sided B&W and colour, spiral binding). */
export function locationRates(loc: Pick<PickupLocationItem, 'pricing'>): Array<[string, number]> {
  const p = loc.pricing ?? {};
  return [
    ['B&W page', p.printing?.a4?.blackAndWhite?.singleSided ?? p.perPageBW ?? FALLBACK.perPageBW],
    ['Colour page', p.printing?.a4?.color?.singleSided ?? p.perPageColor ?? FALLBACK.perPageColor],
    ['Binding', typeof p.binding === 'number' ? p.binding : (p.binding?.spiral ?? FALLBACK.binding)],
  ];
}

/** What the shop offers, as short labels ("Colour", "Double-sided", "Passport photos", …). */
export function locationServices(loc: Pick<PickupLocationItem, 'servicesOffered'>): string[] {
  if (!loc.servicesOffered) return [];
  const s = resolveServicesOffered(loc.servicesOffered);
  const out: string[] = [];
  if (s.printing.enabled) {
    if (s.printing.supportsBlackAndWhite) out.push('B&W');
    if (s.printing.supportsColor) out.push('Colour');
    if (s.printing.supportsDoubleSided) out.push('Double-sided');
    if (s.printing.maxPaperSize === 'a3') out.push('A3');
  }
  if (s.binding.enabled) out.push('Binding');
  if (s.lamination.enabled) out.push('Lamination');
  if (s.plasticFiles.enabled) out.push('Plastic files');
  if (s.photocopying.enabled) out.push('Photocopy');
  if (s.scanning.enabled) out.push('Scanning');
  if (s.photo.passport) out.push('Passport photos');
  if (s.photo.idCard) out.push('ID card copy');
  if (s.photo.miniPrints) out.push('Mini prints');
  return out;
}

/**
 * Full details of a pickup location, shown over the map when its pin is tapped (like the
 * popup the old Leaflet map had): name, address, contact, distance, delivery, this order's
 * price, rates, services, directions, and "Choose this shop".
 */
export function ShopDetailCard({
  loc,
  selected,
  priceText,
  priceNote,
  onChoose,
  onClose,
}: {
  loc: PickupLocationItem;
  selected: boolean;
  priceText: string;
  priceNote: string;
  onChoose: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [loc.key, onClose]);
  const services = locationServices(loc);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-label={`${loc.name} details`}
      data-testid="map-shop-card"
      className="absolute inset-x-2 bottom-2 z-10 max-h-[calc(100%-1rem)] overflow-y-auto rounded-xl border bg-background p-4 shadow-lg outline-none sm:inset-x-auto sm:left-3 sm:bottom-3 sm:w-[360px]"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {loc.type === 'point' ? (
            <span className="inline-flex items-center gap-1 rounded-md bg-indigo-500/10 px-2 py-0.5 text-xs font-semibold text-indigo-600 dark:text-indigo-400">
              <Store className="size-3" aria-hidden />
              Pickup Point
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
              <Building2 className="size-3" aria-hidden />
              {loc.multiShop ? 'Print Shop' : 'Main Workshop'}
            </span>
          )}
          <h3 className="mt-1.5 text-base font-semibold leading-tight">{loc.name}</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {loc.type === 'point' ? (
              <>Pickup point delivered by <strong className="font-medium text-foreground/80">{loc.partnerName}</strong></>
            ) : (
              loc.address
            )}
          </p>
        </div>
        <div className="text-right">
          <p className="text-lg font-semibold tabular-nums">{priceText}</p>
          <p className="text-xs text-muted-foreground">{priceNote}</p>
        </div>
        <Button variant="ghost" size="icon" className="-mr-2 -mt-2 size-8 shrink-0" onClick={onClose} aria-label="Close details">
          <X />
        </Button>
      </div>

      <div className="mt-2.5 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
        {loc.distance !== undefined ? (
          <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 font-medium text-foreground">
            <MapPin className="size-3 text-primary" aria-hidden />
            {loc.distance.toFixed(1)} km away
          </span>
        ) : null}
        {loc.contactNumber ? (
          <a href={`tel:${loc.contactNumber}`} className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 hover:text-foreground">
            <Phone className="size-3" aria-hidden />
            {loc.contactNumber}
          </a>
        ) : null}
        {loc.type === 'shop' && loc.delivery?.self ? (
          <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5">
            <Bike className="size-3" aria-hidden />
            Delivers within {loc.delivery.self.radiusKm} km
          </span>
        ) : null}
        {loc.type === 'shop' && loc.delivery?.courier ? (
          <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5">
            <Truck className="size-3" aria-hidden />
            Courier delivery
          </span>
        ) : null}
      </div>

      <dl className="mt-3 grid grid-cols-3 gap-2 text-xs">
        {locationRates(loc).map(([k, v]) => (
          <div key={k} className="rounded-lg border p-2">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="text-sm font-semibold">₹{v}</dd>
          </div>
        ))}
      </dl>

      {services.length ? (
        <ul className="mt-3 flex flex-wrap gap-1" aria-label="Services">
          {services.map((s) => (
            <li key={s} className="rounded border bg-muted/50 px-1.5 py-0.5 text-[11px] font-medium">{s}</li>
          ))}
        </ul>
      ) : null}

      <GetThere name={loc.name} address={loc.address} point={loc.point} className="mt-3" />

      <Button className={cn('mt-3 w-full')} variant={selected ? 'secondary' : 'default'} onClick={onChoose} aria-pressed={selected}>
        {selected ? (
          <>
            <Check />
            Selected
          </>
        ) : (
          'Choose this shop'
        )}
      </Button>
    </div>
  );
}
