/**
 * Print order pricing. Pure function: the only place an order's price is computed.
 *
 * It reproduces the formulas the site charged before (so prices don't change), with
 * the inputs fixed:
 * - page counts come from upload receipts, never from the browser;
 * - on a mixed-colour file, every page not marked colour is charged as B&W (before,
 *   an empty B&W list made those pages free);
 * - copies, sizes and options are validated;
 * - the delivery charge is computed by the server.
 *
 * Every order is printed by a partner shop and priced with that shop's rates, per file:
 *   (colourPages × perPageColor + bwPages × perPageBW) × (A3 ? 2 : 1) × (double ? 1.5 : 1) × copies
 *   + binding × copies when binding is chosen; rounded up to the rupee.
 * The order page shows the same numbers (src/lib/order/files.ts estimateAtShop). Then delivery is
 * added, and the processing fee is added on top (see money.ts).
 *
 * Rates come from the shop's matrix (pricing.printing.<size>.<mode>.<sided>); the formula above
 * is only the fallback for old shops with flat perPageBW/perPageColor. Also priced here:
 * - Legal: pricing.printing.legal, else the shop's A4 rate, else flat × 1, else the default;
 * - binding: the chosen bindingType's price (without one, the old pick: spiral, staple, perfect);
 * - lamination: per laminated sheet × copies, A4 rate for A4, A3 rate for A3 and Legal
 *   (single-sided: one sheet per page; double-sided: one sheet per two pages);
 * - plastic file: pricing.plasticFiles per copy;
 * - photo products (passport_photo, id_card_copy, mini_prints): pricing.photo.<sheet> × copies,
 *   where copies is the number of sheets.
 * A rate that is set but null, NaN or negative is a QuoteError (before, null made pages free).
 * Which options a shop offers at all is checked separately (src/lib/catalog.ts isOptionAllowed).
 */
import { rupeesToPaise } from '@/lib/payments/money';

export type PageSize = 'A4' | 'A3' | 'Legal';
export type ColorMode = 'color' | 'bw' | 'mixed';
export type Sided = 'single' | 'double';
export type ServiceOption = 'binding' | 'file' | 'service';
export type BindingType = 'spiral' | 'perfect' | 'staple';
/** Products a file can be ordered as (src/lib/catalog.ts). Finishing products are options instead. */
export type PhotoProductId = 'passport_photo' | 'id_card_copy' | 'mini_prints';
export type PrintProductId = 'print_a4' | 'print_a3' | 'print_legal';
export type FileProductId = PrintProductId | PhotoProductId;

export interface QuoteFile {
  name: string;
  pages: number;
  pageSize: PageSize;
  color: ColorMode;
  sided: Sided;
  copies: number;
  colorPages?: number[]; // 1-based page numbers printed in colour (mixed mode)
  service?: ServiceOption;
  bindingType?: BindingType; // with service 'binding'
  lamination?: boolean;
  plasticFile?: boolean;
  /** Defaults to the print product for pageSize. Photo products charge copies × sheet price. */
  product?: FileProductId;
}

export interface PrintModePricing {
  singleSided: number;
  doubleSided: number;
}

export interface PaperSizePricing {
  blackAndWhite: PrintModePricing;
  color: PrintModePricing;
}

export interface PartnerPricing {
  printing?: {
    a4?: PaperSizePricing;
    a3?: PaperSizePricing;
    letter?: PaperSizePricing;
    legal?: PaperSizePricing;
  };
  binding?: {
    spiral?: number;
    perfect?: number;
    staple?: number;
  } | number;
  lamination?: {
    a4?: number;
    a3?: number;
  };
  scanning?: number;
  photocopying?: {
    blackAndWhite?: number;
    color?: number;
  };
  plasticFiles?: number;
  /** Per sheet. Shops without these fields get DEFAULT_PHOTO_PRICING. */
  photo?: {
    passportSheet?: number;
    idCardSheet?: number;
    miniPrintSheet?: number;
  };
  customServices?: Array<{
    name: string;
    price: number;
  }>;
  // Legacy flat fields for backward compatibility
  perPageBW?: number;
  perPageColor?: number;
}

export interface QuoteLine {
  label: string;
  amount: number; // paise
}

export interface QuoteFileResult {
  name: string;
  pages: number;
  colorPageCount: number;
  bwPageCount: number;
  amount: number; // paise, including any service charge for this file
  lines: QuoteLine[];
}

export interface PrintQuote {
  files: QuoteFileResult[];
  delivery: number; // paise
  subtotal: number; // paise, files + delivery, before the processing fee
}

export class QuoteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuoteError';
  }
}

export const MAX_COPIES = 100;

/**
 * Starting prices for photo products, per sheet. These are only defaults: each shop owner
 * can change them in their pricing (pricing.photo).
 */
export const DEFAULT_PHOTO_PRICING = { passportSheet: 50, idCardSheet: 10, miniPrintSheet: 15 } as const;
export const PHOTO_SHEET_KEY: Record<PhotoProductId, keyof typeof DEFAULT_PHOTO_PRICING> = {
  passport_photo: 'passportSheet',
  id_card_copy: 'idCardSheet',
  mini_prints: 'miniPrintSheet',
};
const PHOTO_LABEL: Record<PhotoProductId, string> = { passport_photo: 'Passport photos', id_card_copy: 'ID card copies', mini_prints: 'Mini prints' };
export const PRINT_PRODUCT_SIZE: Record<PrintProductId, PageSize> = { print_a4: 'A4', print_a3: 'A3', print_legal: 'Legal' };
export function isPhotoProduct(id: unknown): id is PhotoProductId {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(PHOTO_SHEET_KEY, id);
}
export function isPrintProduct(id: unknown): id is PrintProductId {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(PRINT_PRODUCT_SIZE, id);
}
export function printProductFor(size: PageSize): PrintProductId {
  return size === 'A3' ? 'print_a3' : size === 'Legal' ? 'print_legal' : 'print_a4';
}

/** Rates used when a shop has not set its own (same as the order page). */
export const DEFAULT_PARTNER_PRICING: PartnerPricing = {
  printing: {
    a4: {
      blackAndWhite: { singleSided: 2, doubleSided: 3 },
      color: { singleSided: 5, doubleSided: 8 },
    },
    a3: {
      blackAndWhite: { singleSided: 4, doubleSided: 6 },
      color: { singleSided: 10, doubleSided: 15 },
    },
    letter: {
      blackAndWhite: { singleSided: 2, doubleSided: 3 },
      color: { singleSided: 5, doubleSided: 8 },
    },
    legal: {
      blackAndWhite: { singleSided: 2, doubleSided: 3 },
      color: { singleSided: 5, doubleSided: 8 },
    },
  },
  binding: {
    spiral: 30,
    perfect: 50,
    staple: 10,
  },
  lamination: {
    a4: 20,
    a3: 40,
  },
  scanning: 5,
  photocopying: {
    blackAndWhite: 2,
    color: 10,
  },
  plasticFiles: 10,
  photo: { ...DEFAULT_PHOTO_PRICING },
};

/**
 * The pricing checkout quotes a shop with: its stored pricing, or for a shop without
 * any, rates derived from the legacy flat fields. The order page, chat quotes and
 * checkout all use this so they show and charge the same.
 */
export function checkoutPartnerPricing(raw: unknown): PartnerPricing {
  if (raw !== undefined && raw !== null) return raw as PartnerPricing;
  // No pricing at all: the legacy flat fields fall back to the defaults
  return { perPageBW: DEFAULT_PARTNER_PRICING.perPageBW, perPageColor: DEFAULT_PARTNER_PRICING.perPageColor, binding: DEFAULT_PARTNER_PRICING.binding };
}

/** Normalize either categorized or legacy partner pricing into standard rates. */
export function normalizePartnerPricing(raw: any): PartnerPricing {
  if (!raw) return DEFAULT_PARTNER_PRICING;
  return raw;
}

/** Colour pages that actually exist in the file, de-duplicated. */
export function normaliseColorPages(colorPages: unknown, pages: number): number[] {
  if (!Array.isArray(colorPages)) return [];
  const set = new Set<number>();
  for (const p of colorPages) {
    if (Number.isInteger(p) && p >= 1 && p <= pages) set.add(p);
  }
  return [...set].sort((a, b) => a - b);
}

function validate(file: QuoteFile, index: number): void {
  const where = `File ${index + 1}`;
  if (!Number.isInteger(file.pages) || file.pages < 1) throw new QuoteError(`${where}: invalid page count`);
  if (file.pageSize !== 'A4' && file.pageSize !== 'A3' && file.pageSize !== 'Legal') throw new QuoteError(`${where}: page size must be A4, A3 or Legal`);
  if (!['color', 'bw', 'mixed'].includes(file.color)) throw new QuoteError(`${where}: invalid colour option`);
  if (file.sided !== 'single' && file.sided !== 'double') throw new QuoteError(`${where}: invalid sides option`);
  if (!Number.isInteger(file.copies) || file.copies < 1 || file.copies > MAX_COPIES) {
    throw new QuoteError(`${where}: copies must be between 1 and ${MAX_COPIES}`);
  }
  if (file.service !== undefined && !['binding', 'file', 'service'].includes(file.service)) {
    throw new QuoteError(`${where}: invalid service option`);
  }
  if (file.bindingType !== undefined) {
    if (!['spiral', 'perfect', 'staple'].includes(file.bindingType)) throw new QuoteError(`${where}: invalid binding type`);
    if (file.service !== 'binding') throw new QuoteError(`${where}: choose binding to pick a binding type`);
  }
  if (file.lamination !== undefined && typeof file.lamination !== 'boolean') throw new QuoteError(`${where}: invalid lamination option`);
  if (file.plasticFile !== undefined && typeof file.plasticFile !== 'boolean') throw new QuoteError(`${where}: invalid plastic file option`);
  if (file.product !== undefined) {
    if (isPhotoProduct(file.product)) {
      if (file.service === 'binding' || file.lamination || file.plasticFile) {
        throw new QuoteError(`${where}: binding, lamination and plastic files are only for documents`);
      }
    } else if (isPrintProduct(file.product)) {
      if (PRINT_PRODUCT_SIZE[file.product] !== file.pageSize) throw new QuoteError(`${where}: the product does not match the page size`);
    } else {
      throw new QuoteError(`${where}: invalid product`);
    }
  }
}

/** A rate the shop has set must be a finite, non-negative number (null is not "free"). */
function rate(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new QuoteError(`This shop has an invalid ${what} price; please choose another shop`);
  }
  return value;
}

const SIZE_KEY: Record<PageSize, 'a4' | 'a3' | 'legal'> = { A4: 'a4', A3: 'a3', Legal: 'legal' };

/** Per-page printing rate in rupees at this shop (see the header for the fallbacks). */
export function printRate(p: PartnerPricing, pageSize: PageSize, mode: 'bw' | 'color', sided: Sided): number {
  const key = SIZE_KEY[pageSize];
  const modeKey = mode === 'color' ? 'color' : 'blackAndWhite';
  const sidedKey = sided === 'double' ? 'doubleSided' : 'singleSided';
  const what = `${pageSize} ${mode === 'color' ? 'colour' : 'B&W'} ${sided}-sided`;
  const matrix = p.printing?.[key]?.[modeKey]?.[sidedKey];
  if (matrix !== undefined) return rate(matrix, what);
  if (key === 'legal') {
    const a4 = p.printing?.a4?.[modeKey]?.[sidedKey];
    if (a4 !== undefined) return rate(a4, what);
  }
  const flat = mode === 'color' ? p.perPageColor : p.perPageBW;
  if (typeof flat === 'number') return rate(flat, what) * (key === 'a3' ? 2 : 1) * (sided === 'double' ? 1.5 : 1);
  return DEFAULT_PARTNER_PRICING.printing![key]![modeKey][sidedKey];
}

/** Binding price per copy. Without a type, the old pick (spiral, then staple, then perfect). */
export function bindingRate(p: PartnerPricing, type?: BindingType): number {
  if (typeof p.binding === 'number') return rate(p.binding, 'binding');
  const b = p.binding ?? undefined;
  if (type) {
    const v = b?.[type];
    return v === undefined ? (DEFAULT_PARTNER_PRICING.binding as Record<BindingType, number>)[type] : rate(v, `${type} binding`);
  }
  return rate(b?.spiral ?? b?.staple ?? b?.perfect ?? 30, 'binding');
}

/** Lamination price per sheet: A4 rate for A4, A3 rate for A3 and Legal. */
export function laminationRate(p: PartnerPricing, pageSize: PageSize): number {
  const key = pageSize === 'A4' ? 'a4' : 'a3';
  const v = p.lamination?.[key];
  return v === undefined ? DEFAULT_PARTNER_PRICING.lamination![key]! : rate(v, `${key.toUpperCase()} lamination`);
}

export function plasticFileRate(p: PartnerPricing): number {
  return p.plasticFiles === undefined ? DEFAULT_PARTNER_PRICING.plasticFiles! : rate(p.plasticFiles, 'plastic file');
}

export function photoSheetRate(p: PartnerPricing, product: PhotoProductId): number {
  const key = PHOTO_SHEET_KEY[product];
  const v = p.photo?.[key];
  return v === undefined ? DEFAULT_PHOTO_PRICING[key] : rate(v, PHOTO_LABEL[product].toLowerCase());
}

function colourSplit(file: QuoteFile): { color: number; bw: number } {
  if (file.color === 'color') return { color: file.pages, bw: 0 };
  if (file.color === 'bw') return { color: 0, bw: file.pages };
  const color = normaliseColorPages(file.colorPages, file.pages).length;
  return { color, bw: file.pages - color };
}

function quotePhotoFile(file: QuoteFile, product: PhotoProductId, p: PartnerPricing): QuoteFileResult {
  const sheets = file.copies;
  const total = Math.ceil(photoSheetRate(p, product) * sheets);
  return {
    name: file.name,
    pages: file.pages,
    colorPageCount: file.pages,
    bwPageCount: 0,
    amount: rupeesToPaise(total),
    lines: [{ label: `${PHOTO_LABEL[product]} × ${sheets} ${sheets === 1 ? 'sheet' : 'sheets'}`, amount: rupeesToPaise(total) }],
  };
}

function quotePartnerFile(file: QuoteFile, p: PartnerPricing): QuoteFileResult {
  if (isPhotoProduct(file.product)) return quotePhotoFile(file, file.product, p);
  const split = colourSplit(file);
  // Only the rates this file uses are looked up (and must be valid)
  const bwRate = split.bw ? printRate(p, file.pageSize, 'bw', file.sided) : 0;
  const colorRate = split.color ? printRate(p, file.pageSize, 'color', file.sided) : 0;
  const printing = (split.color * colorRate + split.bw * bwRate) * file.copies;
  let binding = 0;
  if (file.service === 'binding') {
    binding = bindingRate(p, file.bindingType) * file.copies;
  }
  let lamination = 0;
  const sheets = file.sided === 'double' ? Math.ceil(file.pages / 2) : file.pages;
  if (file.lamination) lamination = laminationRate(p, file.pageSize) * sheets * file.copies;
  let plasticFile = 0;
  if (file.plasticFile) plasticFile = plasticFileRate(p) * file.copies;
  const extras = binding + lamination + plasticFile;
  const totalRupees = Math.ceil(printing + extras);
  const lines: QuoteLine[] = [{ label: 'Printing', amount: rupeesToPaise(totalRupees - extras) }];
  if (binding) lines.push({ label: `${file.bindingType ? `${file.bindingType[0].toUpperCase()}${file.bindingType.slice(1)} binding` : 'Binding'} × ${file.copies}`, amount: rupeesToPaise(binding) });
  if (lamination) lines.push({ label: `Lamination × ${sheets * file.copies} ${sheets * file.copies === 1 ? 'sheet' : 'sheets'}`, amount: rupeesToPaise(lamination) });
  if (plasticFile) lines.push({ label: `Plastic file × ${file.copies}`, amount: rupeesToPaise(plasticFile) });
  return { name: file.name, pages: file.pages, colorPageCount: split.color, bwPageCount: split.bw, amount: rupeesToPaise(totalRupees), lines };
}

export function quotePrintOrder(input: {
  files: QuoteFile[];
  partnerPricing: PartnerPricing;
  deliveryChargePaise?: number;
}): PrintQuote {
  if (!input.files.length) throw new QuoteError('Add at least one file');
  if (input.files.length > 20) throw new QuoteError('At most 20 files per order');

  const p = input.partnerPricing;
  if (typeof p.perPageBW === 'number' && (!Number.isFinite(p.perPageBW) || p.perPageBW < 0)) {
    throw new QuoteError('This shop has invalid prices; please choose another shop');
  }
  if (typeof p.perPageColor === 'number' && (!Number.isFinite(p.perPageColor) || p.perPageColor < 0)) {
    throw new QuoteError('This shop has invalid prices; please choose another shop');
  }
  if (typeof p.binding === 'number' && (!Number.isFinite(p.binding) || p.binding < 0)) {
    throw new QuoteError('This shop has invalid prices; please choose another shop');
  }

  input.files.forEach(validate);

  const files = input.files.map((f) => quotePartnerFile(f, input.partnerPricing));
  const delivery = Math.max(0, Math.round(input.deliveryChargePaise ?? 0));
  return { files, delivery, subtotal: files.reduce((s, f) => s + f.amount, 0) + delivery };
}

/** Parcel weight in kg, matching the order page: 5 g per A4 page (10 g A3, 6 g Legal) + 10 g packaging. */
export function parcelWeightKg(files: Pick<QuoteFile, 'pages' | 'copies' | 'pageSize'>[]): number {
  const grams = files.reduce((sum, f) => sum + f.pages * f.copies * (f.pageSize === 'A3' ? 10 : f.pageSize === 'Legal' ? 6 : 5), 0) + 10;
  return Math.max(0.1, Math.round(grams / 10) / 100);
}
