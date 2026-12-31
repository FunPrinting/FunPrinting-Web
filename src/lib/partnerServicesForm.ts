/**
 * The partner portal's Services form (/partner/services): what a shop offers and its prices.
 *
 * Pure module (no React, no database). The form holds servicesOffered as
 * resolveServicesOffered returns it and every price as the text in its input, prefilled
 * with the rate a customer pays today (the quote's fallbacks included, src/lib/payments/quote.ts).
 *
 * servicesPayload sends only the sections that changed, as the partial
 * servicesOffered / pricing that POST /api/partner/profile accepts
 * (src/lib/partnerCatalogSettings.ts). A changed section sends its whole servicesOffered
 * part and every price that applies to it, so prices shown from defaults get saved.
 * delivery and customServices are never sent.
 */
import { printableSizes, resolveServicesOffered, type CatalogPartner, type ServicesOffered } from '@/lib/catalog';
import { MAX_PRICE, type PartnerPricingInput, type ServicesOfferedInput } from '@/lib/partnerCatalogSettings';
import {
  bindingRate,
  DEFAULT_PARTNER_PRICING,
  laminationRate,
  photoSheetRate,
  plasticFileRate,
  printRate,
  type PageSize,
  type PartnerPricing,
} from '@/lib/payments/quote';

export const SERVICE_SECTIONS = ['printing', 'binding', 'lamination', 'plasticFiles', 'photocopying', 'scanning', 'photo'] as const;
export type ServiceSection = (typeof SERVICE_SECTIONS)[number];
export type FormServices = Pick<ServicesOffered, ServiceSection>;

type SizeKey = 'a4' | 'a3' | 'legal';
type ModeKey = 'blackAndWhite' | 'color';
type SidedKey = 'singleSided' | 'doubleSided';
export type PrintPriceKey = `printing.${SizeKey}.${ModeKey}.${SidedKey}`;
export type PriceKey =
  | PrintPriceKey
  | 'binding.spiral'
  | 'binding.perfect'
  | 'binding.staple'
  | 'lamination.a4'
  | 'lamination.a3'
  | 'plasticFiles'
  | 'photocopying.blackAndWhite'
  | 'photocopying.color'
  | 'scanning'
  | 'photo.passportSheet'
  | 'photo.idCardSheet'
  | 'photo.miniPrintSheet';

export interface ServicesForm {
  services: FormServices;
  /** Input text per price, in rupees ('' when unset or invalid). */
  prices: Record<PriceKey, string>;
}

const SIZE_KEY: Record<PageSize, SizeKey> = { A4: 'a4', A3: 'a3', Legal: 'legal' };
const SIZE_OF: Record<SizeKey, PageSize> = { a4: 'A4', a3: 'A3', legal: 'Legal' };
const PRINT_KEYS: PrintPriceKey[] = (['a4', 'a3', 'legal'] as const).flatMap((s) =>
  (['blackAndWhite', 'color'] as const).flatMap((m) => (['singleSided', 'doubleSided'] as const).map((d) => `printing.${s}.${m}.${d}` as PrintPriceKey))
);
export const PRICE_KEYS: PriceKey[] = [
  ...PRINT_KEYS,
  'binding.spiral',
  'binding.perfect',
  'binding.staple',
  'lamination.a4',
  'lamination.a3',
  'plasticFiles',
  'photocopying.blackAndWhite',
  'photocopying.color',
  'scanning',
  'photo.passportSheet',
  'photo.idCardSheet',
  'photo.miniPrintSheet',
];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const sectionOf = (key: PriceKey) => key.split('.')[0] as ServiceSection;

/** The rate a customer pays today for this price (quote fallbacks included); '' if the saved value is invalid. */
function currentPrice(p: PartnerPricing, key: PriceKey): string {
  const parts = key.split('.');
  try {
    let v: number;
    switch (parts[0]) {
      case 'printing':
        v = printRate(p, SIZE_OF[parts[1] as SizeKey], parts[2] === 'color' ? 'color' : 'bw', parts[3] === 'doubleSided' ? 'double' : 'single');
        break;
      case 'binding':
        v = bindingRate(p, parts[1] as 'spiral' | 'perfect' | 'staple');
        break;
      case 'lamination':
        v = laminationRate(p, parts[1] === 'a3' ? 'A3' : 'A4');
        break;
      case 'plasticFiles':
        v = plasticFileRate(p);
        break;
      case 'photo':
        v = photoSheetRate(p, parts[1] === 'passportSheet' ? 'passport_photo' : parts[1] === 'idCardSheet' ? 'id_card_copy' : 'mini_prints');
        break;
      case 'scanning':
        v = p.scanning ?? DEFAULT_PARTNER_PRICING.scanning!;
        break;
      default: {
        const mode = parts[1] as ModeKey;
        v = p.photocopying?.[mode] ?? DEFAULT_PARTNER_PRICING.photocopying![mode]!;
      }
    }
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? String(v) : '';
  } catch {
    return '';
  }
}

/** The form for a partner as GET /api/partner/profile returns it. */
export function servicesFormFrom(partner: CatalogPartner): ServicesForm {
  const all = resolveServicesOffered(partner.servicesOffered, partner.supportedPrinters);
  const services = Object.fromEntries(SERVICE_SECTIONS.map((s) => [s, structuredClone(all[s])])) as FormServices;
  const pricing = (isObj(partner.pricing) ? partner.pricing : {}) as PartnerPricing;
  const prices = Object.fromEntries(PRICE_KEYS.map((k) => [k, currentPrice(pricing, k)])) as Record<PriceKey, string>;
  return { services, prices };
}

/** Prices that apply to what is switched on, in display order. */
export function pricesFor(section: ServiceSection, s: FormServices): PriceKey[] {
  switch (section) {
    case 'printing': {
      if (!s.printing.enabled) return [];
      const modes: ModeKey[] = [...(s.printing.supportsBlackAndWhite ? ['blackAndWhite' as const] : []), ...(s.printing.supportsColor ? ['color' as const] : [])];
      const sides: SidedKey[] = s.printing.supportsDoubleSided ? ['singleSided', 'doubleSided'] : ['singleSided'];
      return printableSizes(s.printing.maxPaperSize).flatMap((size) => modes.flatMap((m) => sides.map((d) => `printing.${SIZE_KEY[size]}.${m}.${d}` as PrintPriceKey)));
    }
    case 'binding':
      if (!s.binding.enabled) return [];
      return (['spiral', 'perfect', 'staple'] as const).filter((t) => s.binding.types[t]).map((t) => `binding.${t}` as PriceKey);
    case 'lamination':
      if (!s.lamination.enabled) return [];
      return s.lamination.maxSize === 'a3' ? ['lamination.a4', 'lamination.a3'] : ['lamination.a4'];
    case 'plasticFiles':
      return s.plasticFiles.enabled ? ['plasticFiles'] : [];
    case 'photocopying':
      if (!s.photocopying.enabled) return [];
      return s.photocopying.supportsColor ? ['photocopying.blackAndWhite', 'photocopying.color'] : ['photocopying.blackAndWhite'];
    case 'scanning':
      return s.scanning.enabled ? ['scanning'] : [];
    case 'photo':
      return [
        ...(s.photo.passport ? (['photo.passportSheet'] as const) : []),
        ...(s.photo.idCard ? (['photo.idCardSheet'] as const) : []),
        ...(s.photo.miniPrints ? (['photo.miniPrintSheet'] as const) : []),
      ];
  }
}

/** A price input as a number, or an error message for it. */
export function parsePrice(text: string): { value: number } | { error: string } {
  const t = text.trim();
  if (!t) return { error: 'Enter a price' };
  const n = Number(t);
  if (!Number.isFinite(n)) return { error: 'Enter a number' };
  if (n < 0) return { error: 'Must be ₹0 or more' };
  if (n > MAX_PRICE) return { error: `Must be at most ₹${MAX_PRICE.toLocaleString('en-IN')}` };
  return { value: n };
}

export type FormErrors = Partial<Record<PriceKey | ServiceSection, string>>;

/** Errors by price key (and by section for switch combinations); empty when the form can be saved. */
export function validateServicesForm(form: ServicesForm): FormErrors {
  const errors: FormErrors = {};
  const s = form.services;
  for (const section of SERVICE_SECTIONS) {
    for (const key of pricesFor(section, s)) {
      const r = parsePrice(form.prices[key]);
      if ('error' in r) errors[key] = r.error;
    }
  }
  if (s.printing.enabled && !s.printing.supportsBlackAndWhite && !s.printing.supportsColor) errors.printing = 'Choose black & white, colour or both';
  if (s.binding.enabled && !s.binding.types.spiral && !s.binding.types.perfect && !s.binding.types.staple) errors.binding = 'Choose at least one kind of binding';
  return errors;
}

const samePrice = (a: string, b: string) => {
  if (a.trim() === b.trim()) return true;
  const x = parsePrice(a);
  const y = parsePrice(b);
  return 'value' in x && 'value' in y && x.value === y.value;
};

/** Sections whose switches, or whose prices that apply now, differ from the saved form. */
export function changedSections(saved: ServicesForm, form: ServicesForm): ServiceSection[] {
  return SERVICE_SECTIONS.filter(
    (section) =>
      JSON.stringify(saved.services[section]) !== JSON.stringify(form.services[section]) ||
      pricesFor(section, form.services).some((k) => !samePrice(saved.prices[k], form.prices[k]))
  );
}

function setPath(target: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split('.');
  let o = target;
  for (const k of keys.slice(0, -1)) o = (o[k] ??= {}) as Record<string, unknown>;
  o[keys[keys.length - 1]] = value;
}

export interface ServicesPayload {
  servicesOffered?: ServicesOfferedInput;
  pricing?: PartnerPricingInput;
}

/** Partial body for POST /api/partner/profile, or null when nothing changed. Validate first. */
export function servicesPayload(saved: ServicesForm, form: ServicesForm): ServicesPayload | null {
  const sections = changedSections(saved, form);
  if (!sections.length) return null;
  const servicesOffered: Record<string, unknown> = {};
  const pricing: Record<string, unknown> = {};
  for (const section of sections) {
    servicesOffered[section] = structuredClone(form.services[section]);
    for (const key of pricesFor(section, form.services)) {
      const r = parsePrice(form.prices[key]);
      if ('value' in r) setPath(pricing, key, r.value);
    }
  }
  return {
    servicesOffered: servicesOffered as ServicesOfferedInput,
    ...(Object.keys(pricing).length ? { pricing: pricing as PartnerPricingInput } : {}),
  };
}

/**
 * The partner as the catalogue would see it after saving, for the "what customers see"
 * preview (catalogForPartner). A price that is empty or invalid is null, so its product
 * drops out, as it would at checkout.
 */
export function previewPartner(form: ServicesForm): CatalogPartner {
  const pricing: Record<string, unknown> = {};
  for (const key of PRICE_KEYS) {
    const r = parsePrice(form.prices[key]);
    setPath(pricing, key, 'value' in r ? r.value : null);
  }
  return { servicesOffered: form.services, pricing };
}
