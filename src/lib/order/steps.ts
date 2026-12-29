/**
 * The four steps of /order: where, what, how, pickup & pay.
 * Pure helpers only (no React, no fetch), so they are shared and tested.
 *
 * - completedSteps: which steps are done, from the page's state.
 * - initialStep: the step to open on arrival, from the URL (?shop, ?product, ?step, …).
 * - clampStep / nextStep: where the customer may go, and where "Continue" leads.
 * - shopLine / filesLine / optionsLine / pickupLine: the one-line summaries of collapsed steps.
 * - shopPriceLine / paperSizesFor / offeredPhotoProducts: what the chosen shop offers.
 */
import { getProduct, type CatalogProduct } from '@/lib/catalog';
import { describeOptions, type PageSize, type PrintOptions } from '@/lib/order/files';
import { isPhotoProductId, type PhotoProductId } from '@/lib/photo/layout';

export type StepId = 'shop' | 'files' | 'options' | 'pickup';

export interface StepInfo {
  id: StepId;
  /** 1-based, also the ?step= value. */
  n: number;
  title: string;
}

export const STEPS: readonly StepInfo[] = [
  { id: 'shop', n: 1, title: 'Where to print' },
  { id: 'files', n: 2, title: 'What to print' },
  { id: 'options', n: 3, title: 'How to print' },
  { id: 'pickup', n: 4, title: 'Pickup & pay' },
];

const ORDER: StepId[] = STEPS.map((s) => s.id);
export const stepIndex = (id: StepId) => ORDER.indexOf(id);
export const stepInfo = (id: StepId) => STEPS[stepIndex(id)];

/** "2" or "files" → 'files'; anything else → null. */
export function parseStep(value: string | null | undefined): StepId | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  const byNumber = STEPS.find((s) => String(s.n) === v);
  if (byNumber) return byNumber.id;
  return (ORDER as string[]).includes(v) ? (v as StepId) : null;
}

/** What the steps need to know about the order. */
export interface StepState {
  /** A shop is chosen, or one from a QR link is still loading. */
  hasShop: boolean;
  fileCount: number;
  /** Every file's options are valid (fileProblem is null for all). */
  filesOk: boolean;
  /** Nothing stops "Pay" (delivery, slot and price are ready). */
  readyToPay: boolean;
}

export function completedSteps(s: StepState): Record<StepId, boolean> {
  const files = s.fileCount > 0;
  return {
    shop: s.hasShop,
    files,
    options: files && s.filesOk,
    pickup: s.hasShop && files && s.filesOk && s.readyToPay,
  };
}

/** The furthest step the customer can open now. */
export function furthestStep(s: StepState): StepId {
  if (!s.hasShop) return 'shop';
  if (!s.fileCount) return 'files';
  if (!s.filesOk) return 'options';
  return 'pickup';
}

/** `want`, or the furthest step reachable before it. */
export function clampStep(want: StepId, s: StepState): StepId {
  const max = furthestStep(s);
  return stepIndex(want) <= stepIndex(max) ? want : max;
}

/** Where "Continue" on `from` leads: documents already added skip "What to print". */
export function nextStep(from: StepId, s: StepState): StepId {
  if (from === 'shop') return s.fileCount > 0 ? 'options' : 'files';
  if (from === 'files') return 'options';
  return 'pickup';
}

export interface ArrivalParams {
  shop?: string | null;
  product?: string | null;
  step?: string | null;
  editCartItem?: string | null;
  checkout?: string | null;
}

/**
 * The step to open on arrival.
 * - Editing a cart item: only its options (step 3).
 * - Checkout from the cart: the documents are there, choose where to print.
 * - A shop from a QR link (?shop=): the shop is known, so "What to print".
 * - ?step= is honoured when it can be reached (the shop link counts as a shop; files are not known yet).
 */
export function initialStep(p: ArrivalParams): StepId {
  if (p.editCartItem) return 'options';
  const hasShop = Boolean(p.shop);
  const want = parseStep(p.step);
  if (want) return clampStep(want, { hasShop, fileCount: 0, filesOk: true, readyToPay: false });
  if (p.checkout === 'true') return 'shop';
  return hasShop ? 'files' : 'shop';
}

/** The photo product a ?product= link asks for (opens the photo builder at step 2), or null. */
export function photoProductFromParam(product: string | null | undefined): PhotoProductId | null {
  return isPhotoProductId(product) ? product : null;
}

// --- What the shop offers ---------------------------------------------------------

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

/**
 * One line of the shop's prices: "A4 B&W ₹2 · Colour ₹10 · Legal ₹3 · Binding from ₹30".
 * `colorRate` comes from the shop list (the catalogue only has the lowest A4 price). Null without products.
 */
export function shopPriceLine(products: readonly CatalogProduct[] | null | undefined, colorRate?: number | null): string | null {
  if (!products?.length) return null;
  const find = (id: string) => products.find((p) => p.id === id);
  const parts: string[] = [];
  const a4 = find('print_a4');
  if (a4) parts.push(`A4 B&W ${rupees(a4.fromPrice)}/page`);
  if (typeof colorRate === 'number' && Number.isFinite(colorRate) && colorRate > 0) parts.push(`Colour ${rupees(colorRate)}/page`);
  const legal = find('print_legal');
  if (legal) parts.push(`Legal ${rupees(legal.fromPrice)}/page`);
  const a3 = find('print_a3');
  if (a3) parts.push(`A3 ${rupees(a3.fromPrice)}/page`);
  const binding = products.filter((p) => p.id.startsWith('binding_'));
  if (binding.length) parts.push(`Binding from ${rupees(Math.min(...binding.map((b) => b.fromPrice)))}`);
  return parts.length ? parts.join(' · ') : null;
}

const ALL_SIZES: PageSize[] = ['A4', 'A3', 'Legal'];

/** Paper sizes the shop prints (all three while its catalogue is unknown). A4 is always kept. */
export function paperSizesFor(products: readonly CatalogProduct[] | null | undefined): PageSize[] {
  if (!products) return ALL_SIZES;
  const sizes = new Set<PageSize>(['A4']);
  for (const p of products) {
    const size = getProduct(p.id)?.paperSize as PageSize | undefined;
    if (p.category === 'document' && size) sizes.add(size);
  }
  return ALL_SIZES.filter((s) => sizes.has(s));
}

/**
 * Photo products for the "Photos & ID cards" card: the shop's own (empty: hide the card),
 * or undefined (every photo product) when its catalogue could not be loaded.
 */
export function offeredPhotoProducts(products: readonly CatalogProduct[] | null | undefined): PhotoProductId[] | undefined {
  if (!products) return undefined;
  return products.map((p) => p.id).filter(isPhotoProductId);
}

// --- One-line summaries of collapsed steps -----------------------------------------

export interface ShopSummary {
  name: string;
  deliveryPoint?: string;
  address?: string;
  distance?: number;
}

/** "Copy Corner · Station Road, Haldwani · 1.4 km". */
export function shopLine(shop: ShopSummary | undefined): string {
  if (!shop) return 'No shop chosen yet';
  const name = shop.deliveryPoint ? `${shop.deliveryPoint} (via ${shop.name})` : shop.name;
  return [name, shop.deliveryPoint ? undefined : shop.address, typeof shop.distance === 'number' ? `${shop.distance.toFixed(1)} km` : undefined]
    .filter(Boolean)
    .join(' · ');
}

interface FileSummary extends PrintOptions {
  pages: number;
  file: { name: string };
}

/** "notes.pdf · 3 pages" or "2 files · 7 pages". */
export function filesLine(files: readonly FileSummary[]): string {
  if (!files.length) return 'No documents yet';
  const pages = files.reduce((n, f) => n + f.pages, 0);
  const pagesText = `${pages} ${pages === 1 ? 'page' : 'pages'}`;
  return files.length === 1 ? `${files[0].file.name} · ${pagesText}` : `${files.length} files · ${pagesText}`;
}

/** The options of one file, or "2 files: A4 · B&W …" when they all match, else "Different options per file". */
export function optionsLine(files: readonly FileSummary[]): string {
  if (!files.length) return 'No documents yet';
  const lines = new Set(files.map((f) => describeOptions(f)));
  if (lines.size === 1) {
    const [line] = lines;
    return files.length === 1 ? line : `All ${files.length} files: ${line}`;
  }
  return `${files.length} files with their own options`;
}

export interface PickupSummary {
  type: 'pickup' | 'delivery';
  deliveryPoint?: string;
  shopName?: string;
  city?: string;
  slot?: { date: string; label: string } | null;
}

/** "Pickup at Copy Corner · Mon, 5 Jan · 10:00–11:00" or "Home delivery to Haldwani". */
export function pickupLine(p: PickupSummary): string {
  if (p.type === 'delivery') return p.city ? `Home delivery to ${p.city}` : 'Home delivery';
  const where = p.deliveryPoint || p.shopName;
  const base = where ? `Pickup at ${where}` : 'Pickup at the shop';
  if (!p.slot) return base;
  const day = new Date(`${p.slot.date}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${base} · ${day} · ${p.slot.label}`;
}
