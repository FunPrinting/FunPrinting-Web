import { describe, expect, it } from 'vitest';
import { catalogForPartner, PRODUCTS, type CatalogProduct } from '@/lib/catalog';
import { DEFAULT_OPTIONS, type PrintOptions } from '@/lib/order/files';
import { SHOP_CODE_ALPHABET, SHOP_CODE_LENGTH, SHOP_CODE_PATTERN } from '@/lib/shops/code';
import {
  finishingOptions,
  applyServiceToFile,
  CLIENT_SHOP_CODE_PATTERN,
  EMPTY_SELECTION,
  formatFromPrice,
  groupServices,
  isServiceOffered,
  parseShopCode,
  presetForNewFiles,
  SERVICE_DETAIL,
  selectService,
  serviceAction,
  serviceProducts,
} from '@/lib/order/serviceStep';

/** An A4 shop with printing and spiral binding only. */
const shopProducts: CatalogProduct[] = catalogForPartner({
  servicesOffered: { printing: { enabled: true, maxPaperSize: 'a4', supportsColor: true, supportsBlackAndWhite: true }, binding: { enabled: true, types: { spiral: true } } },
  pricing: { perPageBW: 2, perPageColor: 10, binding: 30 },
});

const doc = (over: Partial<PrintOptions> = {}): PrintOptions => ({ ...DEFAULT_OPTIONS, ...over });

describe('serviceProducts', () => {
  it('shows every product to print without prices when there is no shop; finishing is not a card', () => {
    const list = serviceProducts(null);
    expect(list.map((p) => p.id)).toEqual(PRODUCTS.filter((p) => p.category !== 'finishing').map((p) => p.id));
    expect(list.every((p) => p.fromPrice === null && p.offered === undefined)).toBe(true);
  });
  it('shows only what the shop offers to print, with its prices', () => {
    const list = serviceProducts(shopProducts);
    expect(list.map((p) => p.id)).toEqual(['print_a4', 'print_legal']);
    expect(list.find((p) => p.id === 'print_a4')?.fromPrice).toBe(2);
  });
  it('keeps a choice the shop does not offer, marked so the card can say so', () => {
    const list = serviceProducts(shopProducts, 'print_a3');
    expect(list.map((p) => p.id)).toEqual(['print_a4', 'print_a3', 'print_legal']);
    expect(list.find((p) => p.id === 'print_a3')).toMatchObject({ offered: false, fromPrice: null });
    // An offered choice or an unknown id adds nothing
    expect(serviceProducts(shopProducts, 'print_a4')).toHaveLength(2);
    expect(serviceProducts(shopProducts, 'nope')).toHaveLength(2);
  });
  it('a shop with no products shows no cards', () => {
    expect(serviceProducts([])).toEqual([]);
  });
});
describe('finishingOptions', () => {
  it('lists the binding types, lamination and plastic file the shop offers, with prices', () => {
    const f = finishingOptions(shopProducts);
    expect(f.binding).toEqual([{ type: 'spiral', label: 'Spiral', price: 30 }]);
    expect(f.lamination).toBeNull();
    expect(f.plasticFile).toBeNull();
  });
  it('without a shop shows every option without prices (checkout still checks the shop)', () => {
    const f = finishingOptions(null);
    expect(f.binding.map((b) => b.type)).toEqual(['spiral', 'perfect', 'staple']);
    expect(f.binding.every((b) => b.price === null)).toBe(true);
    expect(f.lamination).toEqual({ price: null });
    expect(f.plasticFile).toEqual({ price: null });
  });
});
describe('groupServices', () => {
  it('groups into Documents and Photo in that order', () => {
    const sections = groupServices(serviceProducts(null));
    expect(sections.map((s) => s.label)).toEqual(['Documents', 'Photo']);
    expect(sections[0].products.map((p) => p.id)).toEqual(['print_a4', 'print_a3', 'print_legal']);
    expect(sections[1].products.map((p) => p.id)).toEqual(['passport_photo', 'id_card_copy', 'mini_prints']);
  });
  it('leaves out empty sections', () => {
    expect(groupServices(serviceProducts(shopProducts)).map((s) => s.label)).toEqual(['Documents']);
  });
});
describe('card text', () => {
  it('has a size line for every product', () => {
    for (const p of PRODUCTS) expect(SERVICE_DETAIL[p.id]).toBeTruthy();
    expect(SERVICE_DETAIL.print_a4).toBe('210 × 297 mm');
  });

  it('formats "from" prices', () => {
    expect(formatFromPrice(0.8, 'page')).toBe('from ₹0.80/page');
    expect(formatFromPrice(30, 'book')).toBe('from ₹30/book');
    expect(formatFromPrice(null, 'page')).toBeNull();
    expect(formatFromPrice(Number.NaN, 'page')).toBeNull();
  });
});

describe('isServiceOffered / serviceAction', () => {
  it('is unknown without a shop or a choice', () => {
    expect(isServiceOffered(null, 'print_a4')).toBeNull();
    expect(isServiceOffered(shopProducts, null)).toBeNull();
    expect(isServiceOffered(shopProducts, 'print_a4')).toBe(true);
    expect(isServiceOffered(shopProducts, 'lamination')).toBe(false);
  });

  it('opens the photo builder for photo products only', () => {
    expect(serviceAction('passport_photo')).toBe('photos');
    expect(serviceAction('mini_prints')).toBe('photos');
    expect(serviceAction('print_a3')).toBe('files');
    expect(serviceAction('lamination')).toBe('files');
    expect(serviceAction(null)).toBe('files');
  });
});

describe('selecting services', () => {
  it('a paper size presets new files', () => {
    const s = selectService(EMPTY_SELECTION, 'print_a3');
    expect(s.selectedId).toBe('print_a3');
    expect(presetForNewFiles(s)).toEqual({ pageSize: 'A3' });
    expect(presetForNewFiles(selectService(s, 'print_legal'))).toEqual({ pageSize: 'Legal' });
  });

  it('finishing adds up and keeps the paper size', () => {
    let s = selectService(EMPTY_SELECTION, 'print_a3');
    s = selectService(s, 'binding_spiral');
    s = selectService(s, 'lamination');
    expect(s.selectedId).toBe('lamination');
    expect(presetForNewFiles(s)).toEqual({ pageSize: 'A3', finishing: 'binding', bindingType: 'spiral', lamination: true });
    // Plastic file replaces binding as the finishing, lamination stays
    expect(presetForNewFiles(selectService(s, 'plastic_file'))).toMatchObject({ finishing: 'file', plasticFile: true, lamination: true, pageSize: 'A3' });
  });

  it('a photo product only changes the selection', () => {
    const before = selectService(EMPTY_SELECTION, 'print_a3');
    const s = selectService(before, 'passport_photo');
    expect(s.selectedId).toBe('passport_photo');
    expect(presetForNewFiles(s)).toEqual({ pageSize: 'A3' });
  });

  it('nothing chosen, or an unknown id, presets nothing', () => {
    expect(presetForNewFiles(EMPTY_SELECTION)).toBeUndefined();
    expect(selectService(EMPTY_SELECTION, 'nope')).toBe(EMPTY_SELECTION);
    expect(selectService(EMPTY_SELECTION, null)).toBe(EMPTY_SELECTION);
  });

  it('applies finishing to documents already added, not paper sizes or photo sheets', () => {
    expect(applyServiceToFile(doc(), 'binding_staple')).toMatchObject({ finishing: 'binding', bindingType: 'staple' });
    expect(applyServiceToFile(doc({ pageSize: 'A3' }), 'lamination')).toMatchObject({ pageSize: 'A3', lamination: true });
    const a4 = doc();
    expect(applyServiceToFile(a4, 'print_a3')).toBe(a4);
    expect(applyServiceToFile(a4, 'passport_photo')).toBe(a4);
    const sheet = doc({ product: 'passport_photo', perSheet: 8 });
    expect(applyServiceToFile(sheet, 'lamination')).toBe(sheet);
  });
});

describe('parseShopCode', () => {
  it('agrees with the server shop code format', () => {
    expect(CLIENT_SHOP_CODE_PATTERN.source).toBe(SHOP_CODE_PATTERN.source);
    expect(SHOP_CODE_ALPHABET).toHaveLength(31);
    expect(SHOP_CODE_LENGTH).toBe(6);
  });

  it('reads typed codes', () => {
    expect(parseShopCode('k7m2qp')).toBe('K7M2QP');
    expect(parseShopCode(' K7M-2QP ')).toBe('K7M2QP');
    expect(parseShopCode('K7M2Q')).toBeNull();
    expect(parseShopCode('K7M2Q0')).toBeNull(); // 0 is not in the alphabet
    expect(parseShopCode('')).toBeNull();
    expect(parseShopCode(null)).toBeNull();
  });

  it('reads shop and order links', () => {
    expect(parseShopCode('https://funprinting.store/s/K7M2QP')).toBe('K7M2QP');
    expect(parseShopCode('https://funprinting.store/s/k7m2qp/')).toBe('K7M2QP');
    expect(parseShopCode('https://funprinting.store/order?shop=K7M2QP&product=print_a3')).toBe('K7M2QP');
    expect(parseShopCode('https://funprinting.store/s/NOTACODE')).toBeNull();
    expect(parseShopCode('https://example.com/menu')).toBeNull();
    expect(parseShopCode('javascript:alert(1)//s/K7M2QP')).toBeNull();
  });
});
