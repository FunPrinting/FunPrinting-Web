/**
 * Smart defaults for files added on /order step 2 ("What to print").
 * Pure helpers only (no React, no DOM), so they are shared and tested.
 *
 * - shopCapabilities: what the chosen shop can do (from its catalogue products).
 * - documentSuggestions: one-tap upgrades for a PDF or Word file (both sides, binding, colour),
 *   priced with quotePrintOrder, the same function checkout charges with.
 * - classifyImages: what a batch of photos probably is (ID card, passport photo, mini prints, document).
 * - defaultChips: the short chips on each file card ("A4 · B&W · 1-sided · 12 pages").
 *
 * Defaults are always the cheapest options; colour, both sides and binding are only suggested.
 */
import { getProduct, type CatalogProduct } from '@/lib/catalog';
import { DEFAULT_OPTIONS, type PrintOptions } from '@/lib/order/files';
import { bindingRate, quotePrintOrder, type BindingType, type PartnerPricing, type PhotoProductId, type QuoteFile } from '@/lib/payments/quote';

// --- What the shop can do ----------------------------------------------------------

export interface ShopCapabilities {
  /** The catalogue is known (false: no shop yet or it could not be loaded; nothing is suggested). */
  known: boolean;
  duplex: boolean;
  color: boolean;
  /** Binding types the shop offers, with their price per copy from the catalogue. */
  binding: { type: BindingType; price: number }[];
  /** Photo products the shop offers, in catalogue order. */
  photos: PhotoProductId[];
}

const PHOTO_IDS: PhotoProductId[] = ['id_card_copy', 'passport_photo', 'mini_prints'];
const BINDING_TYPES: BindingType[] = ['spiral', 'perfect', 'staple'];

/** A choice option's values, or null when the product does not list that option. */
function choiceValues(product: CatalogProduct | undefined, key: string): unknown[] | null {
  const opt = product?.options?.find((o) => o.key === key);
  return opt && opt.type === 'choice' ? opt.choices.map((c) => c.value) : null;
}

/**
 * What the shop offers. A print product without a sides or colour option (older catalogue
 * responses) counts as offering both, like the file card's options do.
 */
export function shopCapabilities(products: readonly CatalogProduct[] | null | undefined, pageSize: PrintOptions['pageSize'] = 'A4'): ShopCapabilities {
  if (!products) return { known: false, duplex: false, color: false, binding: [], photos: [] };
  const printId = pageSize === 'A3' ? 'print_a3' : pageSize === 'Legal' ? 'print_legal' : 'print_a4';
  const print = products.find((p) => p.id === printId);
  const sides = choiceValues(print, 'sided');
  const colors = choiceValues(print, 'color');
  return {
    known: true,
    duplex: Boolean(print) && (sides === null || sides.includes('double')),
    color: Boolean(print) && (colors === null || colors.includes('color')),
    binding: BINDING_TYPES.flatMap((type) => {
      const p = products.find((x) => x.id === `binding_${type}`);
      return p ? [{ type, price: p.fromPrice }] : [];
    }),
    photos: PHOTO_IDS.filter((id) => products.some((p) => p.id === id)),
  };
}

// --- Documents -----------------------------------------------------------------------

/** Defaults for a PDF or Word file: A4, B&W, single-sided, all pages, 1 copy, no finishing. */
export function documentDefaults(): PrintOptions {
  return { ...DEFAULT_OPTIONS };
}

export type SuggestionId = 'duplex' | 'binding' | 'color';

export interface Suggestion {
  id: SuggestionId;
  /** "Print on both sides · save ₹6". */
  label: string;
  /** For screen readers: the action and the price in words. */
  ariaLabel: string;
  /** Rupees: negative saves money, positive costs more; null when the shop's prices are unknown. */
  priceDelta: number | null;
  /** What Apply changes on the file. */
  patch: Partial<PrintOptions>;
}

export interface SuggestionInput {
  pages: number;
  options: PrintOptions;
  /** 1-based colour pages found in the file; undefined when not checked (Word, big files). */
  colorPages?: number[];
}

/** Thresholds for the suggestions (pages strictly more than these). */
export const DUPLEX_MIN_PAGES = 10;
export const BINDING_MIN_PAGES = 40;

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

function quoteFile(pages: number, o: PrintOptions): QuoteFile {
  return {
    name: 'file',
    pages: Math.max(1, pages),
    pageSize: o.pageSize,
    color: o.color,
    sided: o.sided,
    copies: Math.max(1, Math.round(o.copies) || 1),
    colorPages: o.color === 'mixed' ? parsePagesList(o.colorInput) : undefined,
    service: o.finishing,
    bindingType: o.finishing === 'binding' ? o.bindingType : undefined,
    lamination: o.lamination || undefined,
    plasticFile: o.plasticFile || undefined,
    product: o.product,
  };
}

/** "1-3, 7" → [1,2,3,7] (only the simple forms compactPages writes). */
function parsePagesList(input: string): number[] {
  const out: number[] = [];
  for (const part of input.split(',')) {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?$/);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let p = a; p <= b; p++) out.push(p);
  }
  return out;
}

/** The price change in rupees of applying `patch`, or null without prices. */
export function priceDelta(pages: number, options: PrintOptions, patch: Partial<PrintOptions>, pricing: PartnerPricing | null | undefined): number | null {
  if (!pricing) return null;
  try {
    const before = quotePrintOrder({ files: [quoteFile(pages, options)], partnerPricing: pricing }).subtotal;
    const after = quotePrintOrder({ files: [quoteFile(pages, { ...options, ...patch })], partnerPricing: pricing }).subtotal;
    return (after - before) / 100;
  } catch {
    return null;
  }
}

/** [1,2,3,7,9,10] → "1-3, 7, 9-10". */
export function compactPages(pages: readonly number[]): string {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    while (i + 1 < sorted.length && sorted[i + 1] === sorted[i] + 1) i++;
    parts.push(start === sorted[i] ? String(start) : `${start}-${sorted[i]}`);
  }
  return parts.join(', ');
}

const BINDING_NAME: Record<BindingType, string> = { spiral: 'spiral binding', perfect: 'perfect binding', staple: 'stapling' };

/** The binding to suggest: spiral if offered, else the cheapest offered type. */
export function suggestedBinding(caps: ShopCapabilities, pricing?: PartnerPricing | null): BindingType | null {
  if (!caps.binding.length) return null;
  if (caps.binding.some((b) => b.type === 'spiral')) return 'spiral';
  const price = (b: { type: BindingType; price: number }) => {
    if (!pricing) return b.price;
    try {
      return bindingRate(pricing, b.type);
    } catch {
      return b.price;
    }
  };
  return [...caps.binding].sort((a, b) => price(a) - price(b))[0].type;
}

/**
 * One-tap upgrades for a document, from its current options (an applied suggestion
 * disappears). Only what the shop offers; prices from its pricing, or the catalogue's
 * binding price when the pricing is not known yet.
 */
export function documentSuggestions(f: SuggestionInput, caps: ShopCapabilities, pricing: PartnerPricing | null | undefined): Suggestion[] {
  const o = f.options;
  if (!caps.known || (o.product && getProduct(o.product)?.category === 'photo')) return [];
  const out: Suggestion[] = [];

  if (f.pages > DUPLEX_MIN_PAGES && caps.duplex && o.sided === 'single') {
    const patch: Partial<PrintOptions> = { sided: 'double' };
    const d = priceDelta(f.pages, o, patch, pricing);
    const price = d === null ? '' : d < 0 ? ` · save ${rupees(-d)}` : d > 0 ? ` · +${rupees(d)}` : ' · same price';
    const spoken = d === null ? '' : d < 0 ? `, saves ${rupees(-d)}` : d > 0 ? `, costs ${rupees(d)} more` : ', same price';
    out.push({ id: 'duplex', label: `Print on both sides${price}`, ariaLabel: `Print on both sides${spoken}`, priceDelta: d, patch });
  }

  const binding = f.pages > BINDING_MIN_PAGES && o.finishing !== 'binding' ? suggestedBinding(caps, pricing) : null;
  if (binding) {
    const patch: Partial<PrintOptions> = { finishing: 'binding', bindingType: binding };
    const fromCatalog = caps.binding.find((b) => b.type === binding)!.price * Math.max(1, o.copies);
    const d = priceDelta(f.pages, o, patch, pricing) ?? fromCatalog;
    const name = BINDING_NAME[binding];
    out.push({ id: 'binding', label: `Add ${name} · ${rupees(d)}`, ariaLabel: `Add ${name}, costs ${rupees(d)}`, priceDelta: d, patch });
  }

  const colorPages = (f.colorPages ?? []).filter((p) => p >= 1 && p <= f.pages);
  if (colorPages.length && caps.color && o.color === 'bw') {
    const n = colorPages.length;
    const whole = n >= f.pages || f.pages < 2;
    const patch: Partial<PrintOptions> = whole ? { color: 'color', colorInput: '' } : { color: 'mixed', colorInput: compactPages(colorPages) };
    const d = priceDelta(f.pages, o, patch, pricing);
    const found = `${n} colour ${n === 1 ? 'page' : 'pages'} found`;
    const price = d === null ? '' : whole ? ` · +${rupees(d)}` : ` for ${rupees(d)}`;
    const label = `${found} · print in colour${price}`;
    const spoken = `${found}. Print ${whole ? 'in colour' : 'those pages in colour'}${d === null ? '' : `, costs ${rupees(d)} more`}`;
    out.push({ id: 'color', label, ariaLabel: spoken, priceDelta: d, patch });
  }
  return out;
}

// --- Images --------------------------------------------------------------------------

export type ImageChoice = PhotoProductId | 'document';

export interface ImageSize {
  width: number;
  height: number;
}

export const ID_CARD_RATIO = 85.6 / 54; // 1.585, either orientation
export const PASSPORT_RATIO = 35 / 45; // 0.778, portrait
export const A4_RATIO = 297 / 210; // 1.414, either orientation
export const LETTER_RATIO = 11 / 8.5; // 1.294, either orientation

const near = (value: number, target: number, tolerance: number) => Math.abs(value - target) / target <= tolerance;

/** What one image looks like from its shape alone (no face detection). */
export function imageShape({ width, height }: ImageSize): 'id_card' | 'passport' | 'document' | 'photo' {
  if (!(width > 0 && height > 0)) return 'photo';
  const long = Math.max(width, height) / Math.min(width, height);
  if (near(long, ID_CARD_RATIO, 0.08)) return 'id_card';
  // A4 first, then passport (portrait only), then letter: a letter page (0.773) and a passport photo (0.778)
  // have nearly the same shape, so a single portrait image of that shape is taken as a passport photo
  if (near(long, A4_RATIO, 0.06)) return 'document';
  if (height > width && near(width / height, PASSPORT_RATIO, 0.1)) return 'passport';
  if (near(long, LETTER_RATIO, 0.06)) return 'document';
  return 'photo';
}

/**
 * What each image of a batch (the photos added together) should be ordered as.
 * - Document-shaped images: print as a document.
 * - 3 or more other photos: mini prints.
 * - 1–2 ID-card-shaped images: an ID card copy (two: front and back).
 * - 1 passport-shaped image: passport photos.
 * - Anything else: print as a document (no plain photo print product exists).
 * Products the shop does not offer fall back to print as document.
 */
export function classifyImages(sizes: readonly (ImageSize | null)[], offered: readonly PhotoProductId[]): ImageChoice[] {
  const shapes = sizes.map((s) => (s ? imageShape(s) : 'photo'));
  const photos = shapes.filter((s) => s !== 'document').length;
  const offer = (id: PhotoProductId): ImageChoice => (offered.includes(id) ? id : 'document');
  return shapes.map((shape) => {
    if (shape === 'document') return 'document';
    if (photos >= 3) return offer('mini_prints');
    if (shape === 'id_card') return offer('id_card_copy');
    if (shape === 'passport' && photos === 1) return offer('passport_photo');
    return 'document';
  });
}

export const IMAGE_CHOICE_LABEL: Record<ImageChoice, string> = {
  id_card_copy: 'ID card',
  passport_photo: 'Passport photo',
  mini_prints: 'Mini prints',
  document: 'Print as document',
};

/** The chips for an image: the shop's photo products, then "Print as document". */
export function imageChoices(offered: readonly PhotoProductId[]): ImageChoice[] {
  return [...PHOTO_IDS.filter((id) => offered.includes(id)), 'document'];
}

/** Options for an image printed as a document: A4 B&W. */
export function imageDocumentDefaults(): PrintOptions {
  return { ...DEFAULT_OPTIONS };
}

// --- Chips on the file card ----------------------------------------------------------

/** ["A4", "B&W", "1-sided", "12 pages"] (plus copies and finishing when set). */
export function defaultChips(f: { pages: number } & PrintOptions): string[] {
  const chips = [f.pageSize, f.color === 'color' ? 'Colour' : f.color === 'mixed' ? 'Some colour' : 'B&W', f.sided === 'double' ? '2-sided' : '1-sided', `${f.pages} ${f.pages === 1 ? 'page' : 'pages'}`];
  if (f.copies > 1) chips.push(`${f.copies} copies`);
  if (f.finishing === 'binding') chips.push(f.bindingType ? `${f.bindingType[0].toUpperCase()}${f.bindingType.slice(1)} binding` : 'Binding');
  return chips;
}
