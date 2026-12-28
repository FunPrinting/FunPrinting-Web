/**
 * The "choose a service" step of /order (and the service cards on /s/[code] and /chat).
 * Pure helpers only (no React, no fetch), so they are shared and tested.
 *
 * - serviceProducts: the cards to show, for a chosen shop or for no shop yet.
 * - groupServices: the cards in sections (Documents, Photo). Binding, lamination and plastic
 *   files are not services of their own: they are options on each document (finishingOptions).
 * - selectService / presetForNewFiles / applyServiceToFile: what tapping a card does to
 *   the file options (via presetForProduct, the same preset the shop QR links use).
 * - parseShopCode: the shop code in a scanned QR (a /s/<code> link) or a typed code.
 */
import { getProduct, PRODUCTS, type CatalogProduct, type ProductCategory, type ProductIcon, type ProductId, type ProductUnit } from '@/lib/catalog';
import { isPhotoProductId } from '@/lib/photo/layout';
import { presetForProduct } from '@/lib/order/productPreset';
import type { PrintOptions } from '@/lib/order/files';

/** A service card. CatalogProduct fits as is (fromPrice set, offered left out). */
export interface ServiceGridProduct {
  id: ProductId;
  label: string;
  description: string;
  unit: ProductUnit;
  category: ProductCategory;
  icon: ProductIcon;
  /** Rupees per unit at the chosen shop; null or missing when no shop is chosen. */
  fromPrice?: number | null;
  /** false: the chosen shop does not offer it (the card is shown disabled). */
  offered?: boolean;
}

export interface ServiceSection {
  category: ProductCategory;
  label: string;
  products: ServiceGridProduct[];
}

const SECTION_LABEL: Record<ProductCategory, string> = { document: 'Documents', finishing: 'Finishing', photo: 'Photo' };
const SECTION_ORDER: ProductCategory[] = ['document', 'photo'];
const CATALOG_ORDER = new Map<string, number>(PRODUCTS.map((p, i) => [p.id, i]));

/** The short line under a card's name: the paper or photo size, or what the finish is. */
export const SERVICE_DETAIL: Record<ProductId, string> = {
  print_a4: '210 × 297 mm',
  print_a3: '297 × 420 mm',
  print_legal: '216 × 356 mm',
  binding_spiral: 'Opens flat',
  binding_perfect: 'Paperback spine',
  binding_staple: 'Corner or spine',
  lamination: 'Clear pouch, per sheet',
  plastic_file: 'Clear A4 folder',
  passport_photo: '35 × 45 mm',
  id_card_copy: '85.6 × 54 mm',
  mini_prints: 'Several per A4 sheet',
};

const UNIT_LABEL: Record<ProductUnit, string> = { page: 'page', book: 'book', sheet: 'sheet', item: 'item' };

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** "from ₹0.80/page", or null without a price. */
export function formatFromPrice(price: number | null | undefined, unit: ProductUnit): string | null {
  if (typeof price !== 'number' || !Number.isFinite(price)) return null;
  return `from ${rupees(price)}/${UNIT_LABEL[unit]}`;
}

/**
 * The cards to show.
 * - No shop (shopProducts null): every product, without prices.
 * - A shop: only what it offers, with its prices. If the customer's current choice is not
 *   among them it stays visible, marked offered: false, so the problem is shown on the card.
 */
function allServiceProducts(shopProducts: readonly CatalogProduct[] | null, selectedId?: string | null): ServiceGridProduct[] {
  if (!shopProducts) {
    return PRODUCTS.map((p) => ({ id: p.id, label: p.label, description: p.description, unit: p.unit, category: p.category, icon: p.icon, fromPrice: null }));
  }
  const out: ServiceGridProduct[] = shopProducts.map((p) => ({
    id: p.id,
    label: p.label,
    description: p.description,
    unit: p.unit,
    category: p.category,
    icon: p.icon,
    fromPrice: p.fromPrice,
  }));
  const def = selectedId ? getProduct(selectedId) : undefined;
  if (def && !out.some((p) => p.id === def.id)) {
    out.push({ id: def.id, label: def.label, description: def.description, unit: def.unit, category: def.category, icon: def.icon, fromPrice: null, offered: false });
  }
  return out.sort((a, b) => (CATALOG_ORDER.get(a.id) ?? 99) - (CATALOG_ORDER.get(b.id) ?? 99));
}

/** The service cards: what to print. Finishing is chosen per document, not here. */
export function serviceProducts(shopProducts: readonly CatalogProduct[] | null, selectedId?: string | null): ServiceGridProduct[] {
  return allServiceProducts(shopProducts, selectedId).filter((p) => p.category !== 'finishing');
}

export type BindingChoice = 'spiral' | 'perfect' | 'staple';
export interface FinishingOptions {
  /** Binding types this shop offers, with the price per copy when known. */
  binding: { type: BindingChoice; label: string; price: number | null }[];
  lamination: { price: number | null } | null;
  plasticFile: { price: number | null } | null;
}
const BINDING_PRODUCTS: [ProductId, BindingChoice, string][] = [
  ['binding_spiral', 'spiral', 'Spiral'],
  ['binding_perfect', 'perfect', 'Perfect'],
  ['binding_staple', 'staple', 'Staple'],
];
/**
 * The finishing a document can get at the chosen shop. Without a shop (or before its
 * catalogue loads) every option is shown without a price; checkout still checks the shop.
 */
export function finishingOptions(shopProducts: readonly CatalogProduct[] | null | undefined): FinishingOptions {
  const known = shopProducts ?? null;
  const offer = (id: ProductId): { price: number | null } | null => {
    if (!known) return { price: null };
    const p = known.find((x) => x.id === id);
    return p ? { price: p.fromPrice ?? null } : null;
  };
  return {
    binding: BINDING_PRODUCTS.flatMap(([id, type, label]) => {
      const o = offer(id);
      return o ? [{ type, label, price: o.price }] : [];
    }),
    lamination: offer('lamination'),
    plasticFile: offer('plastic_file'),
  };
}

/** Cards in sections, in the order Documents, Photo; empty sections left out. */
export function groupServices(products: readonly ServiceGridProduct[]): ServiceSection[] {
  return SECTION_ORDER.map((category) => ({ category, label: SECTION_LABEL[category], products: products.filter((p) => p.category === category) })).filter(
    (s) => s.products.length > 0
  );
}

/** Whether a shop offers a product: null while there is no shop (or its products are unknown). */
export function isServiceOffered(shopProducts: readonly CatalogProduct[] | null, id: string | null | undefined): boolean | null {
  if (!shopProducts || !id) return null;
  return shopProducts.some((p) => p.id === id);
}

/** What the big button does for this service: open the file chooser or the photo sheet builder. */
export function serviceAction(id: string | null | undefined): 'files' | 'photos' {
  return isPhotoProductId(id) ? 'photos' : 'files';
}

// --- What a choice does to the file options ------------------------------------

/**
 * The customer's choices so far. The paper comes from the last document product; finishing
 * accumulates (binding, then lamination = both), like it does on files already added.
 */
export interface ServiceSelection {
  selectedId: ProductId | null;
  paper: Partial<PrintOptions> | null;
  finishing: Partial<PrintOptions> | null;
}

export const EMPTY_SELECTION: ServiceSelection = { selectedId: null, paper: null, finishing: null };

/** The selection after tapping a card. Unknown ids leave it unchanged. */
export function selectService(state: ServiceSelection, id: string | null | undefined): ServiceSelection {
  const def = id ? getProduct(id) : undefined;
  if (!def) return state;
  const preset = presetForProduct(def.id);
  switch (def.category) {
    case 'document':
      return { ...state, selectedId: def.id, paper: preset };
    case 'finishing':
      return { ...state, selectedId: def.id, finishing: { ...state.finishing, ...preset } };
    case 'photo':
      // Photo sheets are made in the photo builder; documents added meanwhile keep the paper and finishing
      return { ...state, selectedId: def.id };
  }
}

/** Options for documents added from now on (undefined: the defaults). */
export function presetForNewFiles(state: ServiceSelection): Partial<PrintOptions> | undefined {
  if (!state.paper && !state.finishing) return undefined;
  return { ...state.paper, ...state.finishing };
}

/**
 * A file after a service card was tapped: finishing products apply to documents already
 * added; paper sizes and photo products only affect new files. Photo sheets never change.
 */
export function applyServiceToFile<T extends PrintOptions>(file: T, id: string | null | undefined): T {
  const def = id ? getProduct(id) : undefined;
  if (!def || def.category !== 'finishing' || isPhotoProductId(file.product)) return file;
  const preset = presetForProduct(def.id);
  return preset ? { ...file, ...preset } : file;
}

// --- Shop codes from a QR or typed in ------------------------------------------

/*
 * Same alphabet and length as src/lib/shops/code.ts. Repeated here because that module
 * imports node's crypto (for generateShopCode) and this one runs in the browser; a test
 * checks that both agree.
 */
export const CLIENT_SHOP_CODE_PATTERN = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;

/**
 * The shop code in a scanned QR or typed text, or null. Accepts a code ("ab3k7q", spaces
 * and dashes ignored), a shop link (https://…/s/AB3K7Q) or an order link (…/order?shop=AB3K7Q).
 */
export function parseShopCode(text: string | null | undefined): string | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const direct = raw.replace(/[\s-]/g, '').toUpperCase();
  if (CLIENT_SHOP_CODE_PATTERN.test(direct)) return direct;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const fromPath = url.pathname.match(/\/s\/([^/]+)\/?$/)?.[1];
  const candidate = (fromPath ? decodeURIComponent(fromPath) : url.searchParams.get('shop') ?? '').trim().toUpperCase();
  return CLIENT_SHOP_CODE_PATTERN.test(candidate) ? candidate : null;
}
