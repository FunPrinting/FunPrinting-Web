import { describe, expect, it } from 'vitest';
import type { CatalogProduct } from '@/lib/catalog';
import { DEFAULT_OPTIONS } from '@/lib/order/files';
import {
  clampStep,
  completedSteps,
  filesLine,
  furthestStep,
  initialStep,
  nextStep,
  offeredPhotoProducts,
  optionsLine,
  paperSizesFor,
  parseStep,
  photoProductFromParam,
  pickupLine,
  shopLine,
  shopPriceLine,
  STEPS,
  type StepState,
} from '@/lib/order/steps';

const product = (id: string, category: CatalogProduct['category'], fromPrice: number) =>
  ({ id, label: id, description: '', unit: 'page', category, icon: 'FileText', fromPrice, options: [] }) as unknown as CatalogProduct;

const NONE: StepState = { hasShop: false, fileCount: 0, filesOk: true, readyToPay: false };
const file = (name: string, pages: number, patch = {}) => ({ ...DEFAULT_OPTIONS, ...patch, pages, file: { name } });

describe('steps', () => {
  it('has four numbered steps', () => {
    expect(STEPS.map((s) => [s.n, s.id])).toEqual([
      [1, 'shop'],
      [2, 'files'],
      [3, 'options'],
      [4, 'pickup'],
    ]);
  });

  it('parses ?step= as a number or a name', () => {
    expect(parseStep('2')).toBe('files');
    expect(parseStep('pickup')).toBe('pickup');
    expect(parseStep(' 4 ')).toBe('pickup');
    expect(parseStep('9')).toBeNull();
    expect(parseStep('')).toBeNull();
    expect(parseStep(null)).toBeNull();
  });
});

describe('completedSteps', () => {
  it('nothing done at first', () => {
    expect(completedSteps(NONE)).toEqual({ shop: false, files: false, options: false, pickup: false });
  });
  it('a file with a problem completes "What" but not "How"', () => {
    expect(completedSteps({ hasShop: true, fileCount: 1, filesOk: false, readyToPay: false })).toEqual({ shop: true, files: true, options: false, pickup: false });
  });
  it('everything ready', () => {
    expect(completedSteps({ hasShop: true, fileCount: 2, filesOk: true, readyToPay: true })).toEqual({ shop: true, files: true, options: true, pickup: true });
  });
  it('pickup is not done without files even if nothing else blocks', () => {
    expect(completedSteps({ hasShop: true, fileCount: 0, filesOk: true, readyToPay: true }).pickup).toBe(false);
  });
});

describe('furthestStep / clampStep / nextStep', () => {
  it('needs a shop, then files, then valid options', () => {
    expect(furthestStep(NONE)).toBe('shop');
    expect(furthestStep({ ...NONE, hasShop: true })).toBe('files');
    expect(furthestStep({ ...NONE, hasShop: true, fileCount: 1, filesOk: false })).toBe('options');
    expect(furthestStep({ ...NONE, hasShop: true, fileCount: 1 })).toBe('pickup');
  });
  it('clamps a step that cannot be opened yet', () => {
    expect(clampStep('pickup', NONE)).toBe('shop');
    expect(clampStep('pickup', { ...NONE, hasShop: true })).toBe('files');
    expect(clampStep('shop', { ...NONE, hasShop: true, fileCount: 3 })).toBe('shop');
  });
  it('continue from the shop skips "What" when documents are there', () => {
    expect(nextStep('shop', NONE)).toBe('files');
    expect(nextStep('shop', { ...NONE, fileCount: 1 })).toBe('options');
    expect(nextStep('files', NONE)).toBe('options');
    expect(nextStep('options', NONE)).toBe('pickup');
  });
});

describe('initialStep', () => {
  it('opens at the shop by default', () => {
    expect(initialStep({})).toBe('shop');
  });
  it('a QR shop link opens at "What to print"', () => {
    expect(initialStep({ shop: 'K7M2QP' })).toBe('files');
    expect(initialStep({ shop: 'K7M2QP', product: 'print_a3' })).toBe('files');
    expect(initialStep({ shop: 'K7M2QP', product: 'passport_photo' })).toBe('files');
  });
  it('editing a cart item opens its options', () => {
    expect(initialStep({ editCartItem: 'c1', shop: 'K7M2QP' })).toBe('options');
  });
  it('checkout from the cart opens at the shop', () => {
    expect(initialStep({ checkout: 'true' })).toBe('shop');
  });
  it('honours ?step= only as far as it can be reached', () => {
    expect(initialStep({ step: '4' })).toBe('shop');
    expect(initialStep({ step: '4', shop: 'K7M2QP' })).toBe('files');
    expect(initialStep({ step: '1', shop: 'K7M2QP' })).toBe('shop');
  });
  it('knows photo products', () => {
    expect(photoProductFromParam('passport_photo')).toBe('passport_photo');
    expect(photoProductFromParam('print_a4')).toBeNull();
    expect(photoProductFromParam(null)).toBeNull();
  });
});

describe('what the shop offers', () => {
  const products = [product('print_a4', 'document', 2), product('print_legal', 'document', 3), product('binding_staple', 'finishing', 10), product('binding_spiral', 'finishing', 30), product('id_card_copy', 'photo', 15)];

  it('prices in one line', () => {
    expect(shopPriceLine(products, 10)).toBe('A4 B&W ₹2/page · Colour ₹10/page · Legal ₹3/page · Binding from ₹10');
    expect(shopPriceLine(products)).toBe('A4 B&W ₹2/page · Legal ₹3/page · Binding from ₹10');
    expect(shopPriceLine([product('print_a3', 'document', 4.5)])).toBe('A3 ₹4.50/page');
    expect(shopPriceLine(null)).toBeNull();
    expect(shopPriceLine([])).toBeNull();
  });
  it('paper sizes', () => {
    expect(paperSizesFor(products)).toEqual(['A4', 'Legal']);
    expect(paperSizesFor([product('print_a3', 'document', 4)])).toEqual(['A4', 'A3']);
    expect(paperSizesFor(null)).toEqual(['A4', 'A3', 'Legal']);
    expect(paperSizesFor(undefined)).toEqual(['A4', 'A3', 'Legal']);
  });
  it('photo products', () => {
    expect(offeredPhotoProducts(products)).toEqual(['id_card_copy']);
    expect(offeredPhotoProducts([product('print_a4', 'document', 2)])).toEqual([]);
    expect(offeredPhotoProducts(null)).toBeUndefined();
  });
});

describe('summary lines', () => {
  it('shop', () => {
    expect(shopLine({ name: 'Copy Corner', address: 'Station Road, Haldwani', distance: 1.42 })).toBe('Copy Corner · Station Road, Haldwani · 1.4 km');
    expect(shopLine({ name: 'Copy Corner', deliveryPoint: 'Hostel gate', address: 'x' })).toBe('Hostel gate (via Copy Corner)');
    expect(shopLine(undefined)).toBe('No shop chosen yet');
  });
  it('files', () => {
    expect(filesLine([file('notes.pdf', 3)])).toBe('notes.pdf · 3 pages');
    expect(filesLine([file('a.pdf', 1)])).toBe('a.pdf · 1 page');
    expect(filesLine([file('a.pdf', 3), file('b.pdf', 4)])).toBe('2 files · 7 pages');
    expect(filesLine([])).toBe('No documents yet');
  });
  it('options', () => {
    expect(optionsLine([file('a.pdf', 3)])).toBe('A4 · B&W · Single-sided · 1 copy');
    expect(optionsLine([file('a.pdf', 3), file('b.pdf', 1)])).toBe('All 2 files: A4 · B&W · Single-sided · 1 copy');
    expect(optionsLine([file('a.pdf', 3), file('b.pdf', 1, { color: 'color' })])).toBe('2 files with their own options');
  });
  it('pickup', () => {
    expect(pickupLine({ type: 'pickup', shopName: 'Copy Corner' })).toBe('Pickup at Copy Corner');
    expect(pickupLine({ type: 'pickup', shopName: 'Copy Corner', deliveryPoint: 'Hostel gate' })).toBe('Pickup at Hostel gate');
    expect(pickupLine({ type: 'pickup', shopName: 'Copy Corner', slot: { date: '2026-01-05', label: '10:00 – 11:00' } })).toBe('Pickup at Copy Corner · Mon, 5 Jan · 10:00 – 11:00');
    expect(pickupLine({ type: 'delivery', city: 'Haldwani' })).toBe('Home delivery to Haldwani');
    expect(pickupLine({ type: 'delivery' })).toBe('Home delivery');
  });
});
