/**
 * The product catalogue: what a customer can order from a shop, shared by the order page,
 * the customer app, the quote (src/lib/payments/quote.ts) and checkout.
 *
 * Pure module (no database, no React) so it runs on the server and in the browser.
 *
 * - PRODUCTS: every product with a stable id, what it needs from servicesOffered, its
 *   "from ₹x" price and the options a customer picks.
 * - catalogForPartner(partner): the products a shop has switched on, with fromPrice.
 * - isOptionAllowed(partner, fileOptions): whether a shop can do one file's options.
 *
 * Paper sizes a shop can print, by servicesOffered.printing.maxPaperSize:
 *   a3 → A4, A3, Legal   a4 → A4, Legal   legal → A4, Legal   letter → A4
 * Legal is allowed at A4 shops on purpose: the A4 office printers shops use take Legal
 * (8.5 × 14 in) through the tray, and an "a4" setting means "a standard printer", not
 * "nothing longer than 297 mm". A Letter-only printer cannot feed the longer Legal sheet.
 * Laminating Legal needs an A3 laminator (it does not fit an A4 pouch).
 *
 * Old shops: missing servicesOffered sections get DEFAULT_SERVICES_OFFERED (printing on,
 * A4, colour and B&W, single-sided; everything else off). Old boolean sections
 * (servicesOffered.binding: true) count as enabled with every type. Like the shop search
 * (/api/partners/nearby), a colour printer or an A3 printer in supportedPrinters also counts.
 */
import {
  bindingRate,
  isPhotoProduct,
  isPrintProduct,
  laminationRate,
  photoSheetRate,
  plasticFileRate,
  printProductFor,
  printRate,
  PRINT_PRODUCT_SIZE,
  QuoteError,
  type BindingType,
  type ColorMode,
  type FileProductId,
  type PageSize,
  type PartnerPricing,
  type PhotoProductId,
  type ServiceOption,
  type Sided,
} from '@/lib/payments/quote';

export type ProductId =
  | 'print_a4'
  | 'print_a3'
  | 'print_legal'
  | 'binding_spiral'
  | 'binding_perfect'
  | 'binding_staple'
  | 'lamination'
  | 'plastic_file'
  | 'passport_photo'
  | 'id_card_copy'
  | 'mini_prints';
export type ProductUnit = 'page' | 'book' | 'sheet' | 'item';
export type ProductCategory = 'document' | 'finishing' | 'photo';
/** lucide-react icon names. */
export type ProductIcon = 'FileText' | 'Printer' | 'ScrollText' | 'BookOpen' | 'Book' | 'Paperclip' | 'Layers' | 'FolderOpen' | 'SquareUser' | 'IdCard' | 'Images';

export type MaxPaperSize = 'a4' | 'a3' | 'letter' | 'legal';

/** servicesOffered with every field present (see resolveServicesOffered). */
export interface ServicesOffered {
  printing: { enabled: boolean; maxPaperSize: MaxPaperSize; supportsColor: boolean; supportsBlackAndWhite: boolean; supportsDoubleSided: boolean };
  binding: { enabled: boolean; types: { spiral: boolean; perfect: boolean; staple: boolean } };
  lamination: { enabled: boolean; maxSize: 'a4' | 'a3' };
  scanning: { enabled: boolean };
  photocopying: { enabled: boolean; supportsColor: boolean };
  plasticFiles: { enabled: boolean };
  delivery: { enabled: boolean };
  photo: { passport: boolean; idCard: boolean; miniPrints: boolean };
  customServices: Array<{ name: string; enabled: boolean; priceUnit: 'per_page' | 'per_item' | 'per_order' }>;
}

/** What a shop offers until its owner changes it (also the Partner model default). */
export const DEFAULT_SERVICES_OFFERED: ServicesOffered = {
  printing: { enabled: true, maxPaperSize: 'a4', supportsColor: true, supportsBlackAndWhite: true, supportsDoubleSided: false },
  binding: { enabled: false, types: { spiral: false, perfect: false, staple: false } },
  lamination: { enabled: false, maxSize: 'a4' },
  scanning: { enabled: false },
  photocopying: { enabled: false, supportsColor: false },
  plasticFiles: { enabled: false },
  delivery: { enabled: false },
  photo: { passport: false, idCard: false, miniPrints: false },
  customServices: [],
};

export function defaultServicesOffered(): ServicesOffered {
  return structuredClone(DEFAULT_SERVICES_OFFERED);
}

/** The partner fields the catalogue reads (a lean Partner document is enough). */
export interface CatalogPartner {
  servicesOffered?: unknown;
  pricing?: unknown;
  supportedPrinters?: Array<{ isColor?: boolean; paperSizes?: string[] }>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);

/** servicesOffered with defaults for missing fields; tolerates old boolean sections. */
export function resolveServicesOffered(raw: unknown, supportedPrinters?: CatalogPartner['supportedPrinters']): ServicesOffered {
  const d = DEFAULT_SERVICES_OFFERED;
  const r = isObj(raw) ? raw : {};
  const section = (key: keyof ServicesOffered): Obj | boolean | undefined => {
    const v = r[key];
    return typeof v === 'boolean' ? v : isObj(v) ? v : undefined;
  };
  const enabled = (key: keyof ServicesOffered, fallback: boolean) => {
    const s = section(key);
    return typeof s === 'boolean' ? s : bool(s?.enabled, fallback);
  };
  const field = (key: keyof ServicesOffered, name: string): unknown => {
    const s = section(key);
    return isObj(s) ? s[name] : undefined;
  };

  const printers = Array.isArray(supportedPrinters) ? supportedPrinters : [];
  const printerColor = printers.some((p) => p?.isColor === true);
  const printerA3 = printers.some((p) => Array.isArray(p?.paperSizes) && p.paperSizes.some((s) => String(s).toUpperCase() === 'A3'));
  const rawMax = field('printing', 'maxPaperSize');
  const maxPaperSize: MaxPaperSize = rawMax === 'a3' || printerA3 ? 'a3' : rawMax === 'letter' || rawMax === 'legal' || rawMax === 'a4' ? rawMax : d.printing.maxPaperSize;

  const binding = section('binding');
  const types = isObj(binding) && isObj(binding.types) ? binding.types : undefined;
  // Old shops stored servicesOffered.binding: true with one binding price: every type counts
  const allTypes = binding === true;
  const photo = isObj(r.photo) ? r.photo : {};
  const maxSize = field('lamination', 'maxSize');

  return {
    printing: {
      enabled: enabled('printing', d.printing.enabled),
      maxPaperSize,
      supportsColor: bool(field('printing', 'supportsColor'), d.printing.supportsColor) || printerColor,
      supportsBlackAndWhite: bool(field('printing', 'supportsBlackAndWhite'), d.printing.supportsBlackAndWhite),
      supportsDoubleSided: bool(field('printing', 'supportsDoubleSided'), d.printing.supportsDoubleSided),
    },
    binding: {
      enabled: enabled('binding', d.binding.enabled),
      types: {
        spiral: allTypes || bool(types?.spiral, false),
        perfect: allTypes || bool(types?.perfect, false),
        staple: allTypes || bool(types?.staple, false),
      },
    },
    lamination: { enabled: enabled('lamination', false), maxSize: maxSize === 'a3' ? 'a3' : 'a4' },
    scanning: { enabled: enabled('scanning', false) },
    photocopying: { enabled: enabled('photocopying', false), supportsColor: bool(field('photocopying', 'supportsColor'), false) },
    plasticFiles: { enabled: enabled('plasticFiles', false) },
    delivery: { enabled: enabled('delivery', false) },
    photo: { passport: bool(photo.passport, false), idCard: bool(photo.idCard, false), miniPrints: bool(photo.miniPrints, false) },
    customServices: Array.isArray(r.customServices) ? (r.customServices as ServicesOffered['customServices']) : [],
  };
}

/** Paper sizes a printer with this maxPaperSize can print (see the header). */
export function printableSizes(max: MaxPaperSize): PageSize[] {
  switch (max) {
    case 'a3':
      return ['A4', 'A3', 'Legal'];
    case 'a4':
    case 'legal':
      return ['A4', 'Legal'];
    case 'letter':
      return ['A4'];
  }
}

// --- Product definitions -------------------------------------------------------

export interface ChoiceOption {
  key: string;
  label: string;
  type: 'choice';
  choices: Array<{ value: string | number; label: string }>;
  default: string | number;
}
export interface NumberOption {
  key: string;
  label: string;
  type: 'number';
  min: number;
  max: number;
  default: number;
}
export type ProductOption = ChoiceOption | NumberOption;

/** A servicesOffered boolean, as a dotted path. */
export type ServiceFlag =
  | 'printing.enabled'
  | 'binding.enabled'
  | 'binding.types.spiral'
  | 'binding.types.perfect'
  | 'binding.types.staple'
  | 'lamination.enabled'
  | 'plasticFiles.enabled'
  | 'photo.passport'
  | 'photo.idCard'
  | 'photo.miniPrints';

export interface ProductDefinition {
  id: ProductId;
  label: string;
  description: string;
  unit: ProductUnit;
  category: ProductCategory;
  icon: ProductIcon;
  /** servicesOffered flags that must all be true. */
  requires: ServiceFlag[];
  /** Print products: the paper size, which the shop's maxPaperSize must allow. */
  paperSize?: PageSize;
  /** "From ₹x": the lowest rate a customer can get. Throws QuoteError on an invalid price. */
  fromPrice: (pricing: PartnerPricing, services: ServicesOffered) => number;
  options: ProductOption[];
}

const COPIES: NumberOption = { key: 'copies', label: 'Copies', type: 'number', min: 1, max: 100, default: 1 };
const SHEETS: NumberOption = { key: 'copies', label: 'Sheets', type: 'number', min: 1, max: 100, default: 1 };
const COLOR: ChoiceOption = {
  key: 'color',
  label: 'Colour',
  type: 'choice',
  choices: [
    { value: 'bw', label: 'Black & white' },
    { value: 'color', label: 'Colour' },
    { value: 'mixed', label: 'Mixed colour' },
  ],
  default: 'bw',
};
const SIDED: ChoiceOption = {
  key: 'sided',
  label: 'Sides',
  type: 'choice',
  choices: [
    { value: 'single', label: 'Single-sided' },
    { value: 'double', label: 'Double-sided' },
  ],
  default: 'single',
};
const perSheet = (values: number[], def: number, label = 'Per sheet'): ChoiceOption => ({
  key: 'perSheet',
  label,
  type: 'choice',
  choices: values.map((v) => ({ value: v, label: `${v} per sheet` })),
  default: def,
});

function printFrom(size: PageSize) {
  return (p: PartnerPricing, s: ServicesOffered) => {
    const modes: Array<'bw' | 'color'> = [];
    if (s.printing.supportsBlackAndWhite) modes.push('bw');
    if (s.printing.supportsColor) modes.push('color');
    const sides: Sided[] = s.printing.supportsDoubleSided ? ['single', 'double'] : ['single'];
    if (!modes.length) throw new QuoteError('No colour mode offered');
    return Math.min(...modes.flatMap((m) => sides.map((sd) => printRate(p, size, m, sd))));
  };
}

const printProduct = (id: 'print_a4' | 'print_a3' | 'print_legal', label: string, description: string, icon: ProductIcon): ProductDefinition => ({
  id,
  label,
  description,
  unit: 'page',
  category: 'document',
  icon,
  requires: ['printing.enabled'],
  paperSize: PRINT_PRODUCT_SIZE[id],
  fromPrice: printFrom(PRINT_PRODUCT_SIZE[id]),
  options: [COLOR, SIDED, COPIES],
});

const bindingProduct = (type: BindingType, label: string, description: string, icon: ProductIcon): ProductDefinition => ({
  id: `binding_${type}`,
  label,
  description,
  unit: 'book',
  category: 'finishing',
  icon,
  requires: ['binding.enabled', `binding.types.${type}`],
  fromPrice: (p) => bindingRate(p, type),
  options: [],
});

const photoProduct = (id: PhotoProductId, label: string, description: string, icon: ProductIcon, flag: ServiceFlag, sheet: ChoiceOption): ProductDefinition => ({
  id,
  label,
  description,
  unit: 'sheet',
  category: 'photo',
  icon,
  requires: [flag],
  fromPrice: (p) => photoSheetRate(p, id),
  options: [sheet, SHEETS],
});

export const PRODUCTS: readonly ProductDefinition[] = [
  printProduct('print_a4', 'A4 printing', 'Documents, notes and assignments on A4 paper', 'FileText'),
  printProduct('print_a3', 'A3 printing', 'Posters, drawings and charts on large A3 paper', 'Printer'),
  printProduct('print_legal', 'Legal printing', 'Legal-size (8.5 × 14 in) documents and forms', 'ScrollText'),
  bindingProduct('spiral', 'Spiral binding', 'Plastic spiral, opens flat', 'BookOpen'),
  bindingProduct('perfect', 'Perfect binding', 'Glued paperback-style spine', 'Book'),
  bindingProduct('staple', 'Stapling', 'Stapled at the corner or spine', 'Paperclip'),
  {
    id: 'lamination',
    label: 'Lamination',
    description: 'Each sheet sealed in a clear plastic pouch',
    unit: 'sheet',
    category: 'finishing',
    icon: 'Layers',
    requires: ['lamination.enabled'],
    fromPrice: (p) => laminationRate(p, 'A4'),
    options: [],
  },
  {
    id: 'plastic_file',
    label: 'Plastic file',
    description: 'Clear plastic file folder for your prints',
    unit: 'item',
    category: 'finishing',
    icon: 'FolderOpen',
    requires: ['plasticFiles.enabled'],
    fromPrice: (p) => plasticFileRate(p),
    options: [],
  },
  photoProduct('passport_photo', 'Passport photos', 'Passport-size photos printed on photo paper', 'SquareUser', 'photo.passport', perSheet([4, 6, 8], 8, 'Photos per sheet')),
  photoProduct('id_card_copy', 'ID card copy', 'Front and back of an ID card on one sheet', 'IdCard', 'photo.idCard', perSheet([1, 2, 4], 1, 'Cards per sheet')),
  photoProduct('mini_prints', 'Mini prints', 'Small photo prints, several on one sheet', 'Images', 'photo.miniPrints', perSheet([2, 4, 6], 4, 'Prints per sheet')),
];

const BY_ID = new Map<string, ProductDefinition>(PRODUCTS.map((p) => [p.id, p]));

export function getProduct(id: string): ProductDefinition | undefined {
  return BY_ID.get(id);
}

function flag(s: ServicesOffered, path: ServiceFlag): boolean {
  let v: unknown = s;
  for (const k of path.split('.')) v = isObj(v) ? v[k] : undefined;
  return v === true;
}

function productEnabled(def: ProductDefinition, s: ServicesOffered): boolean {
  if (!def.requires.every((f) => flag(s, f))) return false;
  if (def.paperSize && !printableSizes(s.printing.maxPaperSize).includes(def.paperSize)) return false;
  if (def.category === 'document' && !s.printing.supportsBlackAndWhite && !s.printing.supportsColor) return false;
  return true;
}

/** A product as the catalogue API returns it (JSON-safe, no shop internals). */
export interface CatalogProduct {
  id: ProductId;
  label: string;
  description: string;
  unit: ProductUnit;
  category: ProductCategory;
  icon: ProductIcon;
  /** Rupees: the lowest price per unit at this shop. */
  fromPrice: number;
  /** Options narrowed to what this shop offers (e.g. no double-sided at a single-sided shop). */
  options: ProductOption[];
}

function optionsFor(def: ProductDefinition, s: ServicesOffered): ProductOption[] {
  return def.options.map((o) => {
    if (o.type !== 'choice') return o;
    let choices = o.choices;
    if (o.key === 'color') {
      choices = choices.filter((c) => (c.value === 'bw' ? s.printing.supportsBlackAndWhite : c.value === 'color' ? s.printing.supportsColor : s.printing.supportsBlackAndWhite && s.printing.supportsColor));
    } else if (o.key === 'sided' && !s.printing.supportsDoubleSided) {
      choices = choices.filter((c) => c.value === 'single');
    }
    const def0 = choices.some((c) => c.value === o.default) ? o.default : choices[0].value;
    return { ...o, choices, default: def0 };
  });
}

/**
 * The products this shop has switched on, with "from" prices. A product whose price the
 * shop has set to something invalid (null, NaN, negative) is left out: it could not be
 * ordered anyway, since the quote refuses it.
 */
export function catalogForPartner(partner: CatalogPartner): CatalogProduct[] {
  const services = resolveServicesOffered(partner.servicesOffered, partner.supportedPrinters);
  const pricing = (isObj(partner.pricing) ? partner.pricing : {}) as PartnerPricing;
  const out: CatalogProduct[] = [];
  for (const def of PRODUCTS) {
    if (!productEnabled(def, services)) continue;
    let fromPrice: number;
    try {
      fromPrice = def.fromPrice(pricing, services);
    } catch (error) {
      if (error instanceof QuoteError) continue;
      throw error;
    }
    out.push({
      id: def.id,
      label: def.label,
      description: def.description,
      unit: def.unit,
      category: def.category,
      icon: def.icon,
      fromPrice,
      options: optionsFor(def, services),
    });
  }
  return out;
}

/** The options of one file, as checkout and the quote see them. */
export interface CatalogFileOptions {
  product?: FileProductId;
  pageSize: PageSize;
  color: ColorMode;
  sided: Sided;
  service?: ServiceOption;
  bindingType?: BindingType;
  lamination?: boolean;
  plasticFile?: boolean;
  perSheet?: number;
}

export type OptionCheck = { ok: true } | { ok: false; reason: string };

const BINDING_ORDER: BindingType[] = ['spiral', 'staple', 'perfect'];
const BINDING_LABEL: Record<BindingType, string> = { spiral: 'Spiral binding', perfect: 'Perfect binding', staple: 'Stapling' };

/** The binding a shop uses when the customer did not pick a type (first enabled of spiral, staple, perfect). */
export function defaultBindingType(partner: CatalogPartner): BindingType | undefined {
  const s = resolveServicesOffered(partner.servicesOffered, partner.supportedPrinters);
  if (!s.binding.enabled) return undefined;
  return BINDING_ORDER.find((t) => s.binding.types[t]);
}

/** Whether this shop offers these options. The reason is shown to the customer. */
export function isOptionAllowed(partner: CatalogPartner, f: CatalogFileOptions): OptionCheck {
  const s = resolveServicesOffered(partner.servicesOffered, partner.supportedPrinters);
  const no = (reason: string): OptionCheck => ({ ok: false, reason });
  const productId = f.product ?? printProductFor(f.pageSize);
  const def = getProduct(productId);
  if (!def) return no('This product does not exist');

  if (isPhotoProduct(productId)) {
    if (!productEnabled(def, s)) return no(`This shop does not offer ${def.label.toLowerCase()}`);
    if (f.service === 'binding' || f.lamination || f.plasticFile) return no('Binding, lamination and plastic files are only for documents');
    if (f.perSheet !== undefined) {
      const opt = def.options.find((o) => o.key === 'perSheet');
      if (opt?.type === 'choice' && !opt.choices.some((c) => c.value === f.perSheet)) return no(`${def.label}: choose ${opt.choices.map((c) => c.value).join(', ')} per sheet`);
    }
    return { ok: true };
  }
  if (!isPrintProduct(productId)) return no(`${def.label} is a finishing option, not something to print`);
  if (def.paperSize !== f.pageSize) return no('The product does not match the page size');

  if (!s.printing.enabled) return no('This shop is not taking print orders');
  if (!printableSizes(s.printing.maxPaperSize).includes(f.pageSize)) return no(`This shop cannot print ${f.pageSize}. Choose another size or shop.`);
  if (f.color === 'color' && !s.printing.supportsColor) return no('This shop prints in black & white only');
  if (f.color === 'bw' && !s.printing.supportsBlackAndWhite) return no('This shop prints in colour only');
  if (f.color === 'mixed' && !(s.printing.supportsColor && s.printing.supportsBlackAndWhite)) {
    return no(s.printing.supportsColor ? 'This shop prints in colour only' : 'This shop prints in black & white only');
  }
  if (f.sided === 'double' && !s.printing.supportsDoubleSided) return no('This shop does not print double-sided');

  if (f.bindingType && f.service !== 'binding') return no('Choose binding to pick a binding type');
  if (f.service === 'binding') {
    if (!s.binding.enabled) return no('This shop does not offer binding');
    const type = f.bindingType ?? defaultBindingType(partner);
    if (!type) return no('This shop does not offer binding');
    if (!s.binding.types[type]) return no(`This shop does not offer ${BINDING_LABEL[type].toLowerCase()}`);
  }
  if (f.lamination) {
    if (!s.lamination.enabled) return no('This shop does not offer lamination');
    if (f.pageSize !== 'A4' && s.lamination.maxSize !== 'a3') return no(`This shop can only laminate A4, not ${f.pageSize}`);
  }
  if (f.plasticFile && !s.plasticFiles.enabled) return no('This shop does not offer plastic files');
  return { ok: true };
}

// --- Shops ---------------------------------------------------------------------
//
// A partner has one or more shops (src/models/Shop.ts). Prices are the partner's;
// services are switched on per shop, within what the partner offers. Shop.services is
// a partial servicesOffered: a missing section or field means "same as the partner".

/** Shop.services: any part of servicesOffered. */
type DeepPartial<T> = { [K in keyof T]?: T[K] extends unknown[] ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K] };
export type ShopServices = DeepPartial<ServicesOffered>;

/** The shop fields the catalogue reads. */
export interface CatalogShop {
  services?: unknown;
}

const PAPER_RANK: Record<MaxPaperSize, number> = { letter: 0, a4: 1, legal: 1, a3: 2 };

/**
 * What a shop really offers: the partner's services (resolveServicesOffered) narrowed by
 * the shop's own switches. A shop can never offer more than its partner: a flag is on
 * only if it is on for both, and the paper and lamination sizes are the smaller one.
 */
export function effectiveShopServices(partner: CatalogPartner, shop: CatalogShop | null | undefined): ServicesOffered {
  const p = resolveServicesOffered(partner.servicesOffered, partner.supportedPrinters);
  const raw = shop && isObj(shop.services) ? shop.services : null;
  if (!raw) return p;
  const sec = (key: string): Obj => (isObj(raw[key]) ? (raw[key] as Obj) : {});
  // A flag the shop does not mention follows the partner
  const and = (partnerValue: boolean, shopValue: unknown) => partnerValue && (typeof shopValue === 'boolean' ? shopValue : true);
  const pr = sec('printing');
  const shopMax = pr.maxPaperSize;
  const maxPaperSize: MaxPaperSize =
    (shopMax === 'a3' || shopMax === 'a4' || shopMax === 'letter' || shopMax === 'legal') && PAPER_RANK[shopMax] < PAPER_RANK[p.printing.maxPaperSize]
      ? shopMax
      : p.printing.maxPaperSize;
  const bi = sec('binding');
  const types = isObj(bi.types) ? (bi.types as Obj) : {};
  const la = sec('lamination');
  const pc = sec('photocopying');
  const ph = sec('photo');
  const custom = Array.isArray(raw.customServices) ? (raw.customServices as Array<{ name?: unknown; enabled?: unknown }>) : [];
  return {
    printing: {
      enabled: and(p.printing.enabled, pr.enabled),
      maxPaperSize,
      supportsColor: and(p.printing.supportsColor, pr.supportsColor),
      supportsBlackAndWhite: and(p.printing.supportsBlackAndWhite, pr.supportsBlackAndWhite),
      supportsDoubleSided: and(p.printing.supportsDoubleSided, pr.supportsDoubleSided),
    },
    binding: {
      enabled: and(p.binding.enabled, bi.enabled),
      types: {
        spiral: and(p.binding.types.spiral, types.spiral),
        perfect: and(p.binding.types.perfect, types.perfect),
        staple: and(p.binding.types.staple, types.staple),
      },
    },
    lamination: { enabled: and(p.lamination.enabled, la.enabled), maxSize: la.maxSize === 'a4' ? 'a4' : p.lamination.maxSize },
    scanning: { enabled: and(p.scanning.enabled, sec('scanning').enabled) },
    photocopying: { enabled: and(p.photocopying.enabled, pc.enabled), supportsColor: and(p.photocopying.supportsColor, pc.supportsColor) },
    plasticFiles: { enabled: and(p.plasticFiles.enabled, sec('plasticFiles').enabled) },
    delivery: { enabled: and(p.delivery.enabled, sec('delivery').enabled) },
    photo: { passport: and(p.photo.passport, ph.passport), idCard: and(p.photo.idCard, ph.idCard), miniPrints: and(p.photo.miniPrints, ph.miniPrints) },
    customServices: p.customServices.map((c) => ({ ...c, enabled: and(Boolean(c.enabled), custom.find((s) => s?.name === c.name)?.enabled) })),
  };
}

/**
 * The partner as the catalogue should see it at one shop: the shop's effective services
 * and the partner's prices. supportedPrinters is dropped, since it would switch colour
 * or A3 back on at a shop that turned them off (resolveServicesOffered counts printers).
 */
export function shopCatalogPartner(partner: CatalogPartner, shop: CatalogShop | null | undefined): CatalogPartner {
  if (!shop) return partner;
  return { servicesOffered: effectiveShopServices(partner, shop), pricing: partner.pricing };
}

/** The products one shop offers, at the partner's prices. */
export function catalogForShop(partner: CatalogPartner, shop: CatalogShop | null | undefined): CatalogProduct[] {
  return catalogForPartner(shopCatalogPartner(partner, shop));
}

/**
 * Switches in a shop's services that turn on something the partner does not offer
 * (empty if none). Shop forms and the shop API refuse such services with these messages.
 */
export function shopServicesViolations(partner: CatalogPartner, services: unknown): string[] {
  if (!isObj(services)) return [];
  const p = resolveServicesOffered(partner.servicesOffered, partner.supportedPrinters);
  const out: string[] = [];
  const walk = (shopPart: unknown, partnerPart: unknown, path: string) => {
    if (!isObj(shopPart)) return;
    for (const [k, v] of Object.entries(shopPart)) {
      const pv = isObj(partnerPart) ? partnerPart[k] : undefined;
      const here = path ? `${path}.${k}` : k;
      if (v === true && pv !== true) out.push(`${here}: your business does not offer this; switch it on in your services first`);
      else if (isObj(v)) walk(v, pv, here);
    }
  };
  for (const [key, value] of Object.entries(services)) {
    if (key === 'customServices') {
      if (!Array.isArray(value)) continue;
      for (const c of value as Array<{ name?: unknown; enabled?: unknown }>) {
        if (c?.enabled === true && !p.customServices.some((pc) => pc.name === c.name && pc.enabled)) out.push(`customServices.${String(c?.name)}: your business does not offer this`);
      }
      continue;
    }
    walk(value, (p as unknown as Obj)[key], key);
  }
  const shopMax = isObj(services.printing) ? services.printing.maxPaperSize : undefined;
  if ((shopMax === 'a3' || shopMax === 'a4' || shopMax === 'letter' || shopMax === 'legal') && PAPER_RANK[shopMax] > PAPER_RANK[p.printing.maxPaperSize]) {
    out.push(`printing.maxPaperSize: your business prints up to ${p.printing.maxPaperSize.toUpperCase()}`);
  }
  const lamMax = isObj(services.lamination) ? services.lamination.maxSize : undefined;
  if (lamMax === 'a3' && p.lamination.maxSize !== 'a3') out.push('lamination.maxSize: your business laminates up to A4');
  return out;
}
