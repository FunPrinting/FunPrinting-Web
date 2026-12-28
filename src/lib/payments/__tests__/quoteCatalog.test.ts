import { describe, expect, it } from 'vitest';
import { DEFAULT_PHOTO_PRICING, quotePrintOrder, QuoteError, type PartnerPricing, type QuoteFile } from '@/lib/payments/quote';

const file = (o: Partial<QuoteFile> = {}): QuoteFile => ({ name: 'a.pdf', pages: 10, pageSize: 'A4', color: 'bw', sided: 'single', copies: 1, ...o });
const total = (f: Partial<QuoteFile>, p: PartnerPricing) => quotePrintOrder({ files: [file(f)], partnerPricing: p }).subtotal;

const shop: PartnerPricing = {
  printing: {
    a4: { blackAndWhite: { singleSided: 2, doubleSided: 3 }, color: { singleSided: 5, doubleSided: 8 } },
    a3: { blackAndWhite: { singleSided: 4, doubleSided: 6 }, color: { singleSided: 10, doubleSided: 15 } },
    legal: { blackAndWhite: { singleSided: 2.5, doubleSided: 4 }, color: { singleSided: 7, doubleSided: 11 } },
  },
  binding: { spiral: 30, perfect: 50, staple: 10 },
  lamination: { a4: 20, a3: 40 },
  plasticFiles: 12,
  photo: { passportSheet: 60, idCardSheet: 8, miniPrintSheet: 20 },
};

describe('quote: every catalogue product', () => {
  it('print_a4, print_a3, print_legal use their own rate', () => {
    expect(total({ product: 'print_a4' }, shop)).toBe(2000); // 10 × ₹2
    expect(total({ product: 'print_a3', pageSize: 'A3' }, shop)).toBe(4000); // 10 × ₹4
    expect(total({ product: 'print_legal', pageSize: 'Legal' }, shop)).toBe(2500); // 10 × ₹2.5
    expect(total({ pageSize: 'Legal', color: 'color', sided: 'double' }, shop)).toBe(11000); // 10 × ₹11
  });
  it('binding_spiral, binding_perfect, binding_staple: the chosen type is charged per copy', () => {
    expect(total({ service: 'binding', bindingType: 'spiral', copies: 2 }, shop)).toBe((40 + 60) * 100);
    expect(total({ service: 'binding', bindingType: 'perfect', copies: 2 }, shop)).toBe((40 + 100) * 100);
    expect(total({ service: 'binding', bindingType: 'staple', copies: 2 }, shop)).toBe((40 + 20) * 100);
    const q = quotePrintOrder({ files: [file({ service: 'binding', bindingType: 'perfect' })], partnerPricing: shop });
    expect(q.files[0].lines).toEqual([{ label: 'Printing', amount: 2000 }, { label: 'Perfect binding × 1', amount: 5000 }]);
  });
  it('binding without a type keeps the old pick (spiral first)', () => {
    expect(total({ service: 'binding' }, shop)).toBe(2000 + 3000);
    expect(total({ service: 'binding' }, { ...shop, binding: { staple: 10, perfect: 50 } })).toBe(2000 + 1000);
  });
  it('a flat binding price applies to every type', () => {
    expect(total({ service: 'binding', bindingType: 'perfect' }, { ...shop, binding: 25 })).toBe(2000 + 2500);
  });
  it('lamination: per sheet × copies, A4 rate for A4, A3 rate for A3 and Legal', () => {
    expect(total({ lamination: true, pages: 3, copies: 2 }, shop)).toBe((12 + 3 * 2 * 20) * 100);
    expect(total({ lamination: true, pages: 3, pageSize: 'A3' }, shop)).toBe((12 + 3 * 40) * 100);
    expect(total({ lamination: true, pages: 3, pageSize: 'Legal' }, shop)).toBe((7.5 + 3 * 40 + 0.5) * 100); // ₹127.5 → ₹128
    // Double-sided: 3 pages on 2 sheets
    expect(total({ lamination: true, pages: 3, sided: 'double' }, shop)).toBe((9 + 2 * 20) * 100);
  });
  it('plastic_file: per copy', () => {
    const q = quotePrintOrder({ files: [file({ plasticFile: true, copies: 3 })], partnerPricing: shop });
    expect(q.subtotal).toBe((60 + 36) * 100);
    expect(q.files[0].lines.at(-1)).toEqual({ label: 'Plastic file × 3', amount: 3600 });
  });
  it('passport_photo, id_card_copy, mini_prints: sheet price × sheets (copies), whatever the page count', () => {
    expect(total({ product: 'passport_photo', copies: 2, pages: 1 }, shop)).toBe(12000);
    expect(total({ product: 'id_card_copy', copies: 3, pages: 2 }, shop)).toBe(2400);
    expect(total({ product: 'mini_prints', copies: 1, pages: 4 }, shop)).toBe(2000);
  });
  it('photo products default to ₹50 / ₹10 / ₹15 per sheet when the shop has not set prices', () => {
    expect(DEFAULT_PHOTO_PRICING).toEqual({ passportSheet: 50, idCardSheet: 10, miniPrintSheet: 15 });
    expect(total({ product: 'passport_photo' }, {})).toBe(5000);
    expect(total({ product: 'id_card_copy' }, {})).toBe(1000);
    expect(total({ product: 'mini_prints' }, {})).toBe(1500);
  });
  it('rejects finishing on photo products, a product that does not match the size, and finishing ids as products', () => {
    expect(() => total({ product: 'passport_photo', lamination: true }, shop)).toThrow(QuoteError);
    expect(() => total({ product: 'print_a3', pageSize: 'A4' }, shop)).toThrow(QuoteError);
    expect(() => total({ product: 'lamination' as never }, shop)).toThrow(QuoteError);
    expect(() => total({ bindingType: 'spiral' }, shop)).toThrow(/choose binding/);
    expect(() => total({ service: 'binding', bindingType: 'glue' as never }, shop)).toThrow(QuoteError);
  });
});

describe('quote: Legal size fallbacks', () => {
  it('a shop without Legal prices is charged its A4 rate', () => {
    const printing = { ...shop.printing, legal: undefined };
    expect(total({ pageSize: 'Legal' }, { ...shop, printing })).toBe(2000);
  });
  it('flat-priced shops: Legal at the flat rate (no A3 multiplier)', () => {
    expect(total({ pageSize: 'Legal', sided: 'double' }, { perPageBW: 2, perPageColor: 10 })).toBe(3000);
  });
  it('Legal is a valid page size; Letter is not', () => {
    expect(() => total({ pageSize: 'Letter' as never }, shop)).toThrow(QuoteError);
  });
});

describe('quote: invalid prices are refused, never free', () => {
  const broken = (path: (p: any) => void) => {
    const p = structuredClone(shop) as any;
    path(p);
    return p as PartnerPricing;
  };
  it.each([
    ['null A4 B&W', broken((p) => { p.printing.a4.blackAndWhite.singleSided = null; }), {}],
    ['NaN A4 colour', broken((p) => { p.printing.a4.color.singleSided = NaN; }), { color: 'color' as const }],
    ['negative Legal', broken((p) => { p.printing.legal.blackAndWhite.singleSided = -1; }), { pageSize: 'Legal' as const }],
    ['null A3 in mixed', broken((p) => { p.printing.a3.color.singleSided = null; }), { pageSize: 'A3' as const, color: 'mixed' as const, colorPages: [1] }],
    ['null spiral', broken((p) => { p.binding.spiral = null; }), { service: 'binding' as const, bindingType: 'spiral' as const }],
    ['NaN perfect', broken((p) => { p.binding.perfect = NaN; }), { service: 'binding' as const, bindingType: 'perfect' as const }],
    ['negative lamination', broken((p) => { p.lamination.a4 = -5; }), { lamination: true }],
    ['null plastic file', broken((p) => { p.plasticFiles = null; }), { plasticFile: true }],
    ['Infinity passport', broken((p) => { p.photo.passportSheet = Infinity; }), { product: 'passport_photo' as const }],
    ['string id card', broken((p) => { p.photo.idCardSheet = '10'; }), { product: 'id_card_copy' as const }],
  ])('%s', (_name, pricing, f) => {
    expect(() => total(f as Partial<QuoteFile>, pricing)).toThrow(QuoteError);
  });
  it('a broken rate the file does not use does not block it', () => {
    expect(total({}, broken((p) => { p.printing.a4.color.singleSided = null; }))).toBe(2000);
  });
});

/**
 * Locked: the totals (paise) the quote gave before the catalogue change, for every
 * size/colour/sides/finishing combination, 7 pages × 3 copies, colour pages [1, 4] when mixed.
 * The flat shop is the fixture of pricing.test.ts.
 */
describe('quote: old shops price exactly as before', () => {
  const partners: Record<string, PartnerPricing> = {
    flat: { perPageBW: 2, perPageColor: 10, binding: 30 },
    flatObjBinding: { perPageBW: 1.25, perPageColor: 7, binding: { staple: 12, perfect: 40 } },
    matrixA4Only: { printing: { a4: { blackAndWhite: { singleSided: 5, doubleSided: 8 }, color: { singleSided: 10, doubleSided: 15 } } }, binding: { spiral: 30, perfect: 50, staple: 10 } },
    empty: {},
  };
  const BEFORE: Record<string, number[]> = {"flat":[4200,13200,4200,6300,15300,6300,21000,30000,21000,31500,40500,31500,9000,18000,9000,13500,22500,13500,8400,17400,8400,12600,21600,12600,42000,51000,42000,63000,72000,63000,18000,27000,18000,27000,36000,27000],"flatObjBinding":[2700,6300,2700,4000,7600,4000,14700,18300,14700,22100,25700,22100,6100,9700,6100,9200,12800,9200,5300,8900,5300,7900,11500,7900,29400,33000,29400,44100,47700,44100,12200,15800,12200,18300,21900,18300],"matrixA4Only":[10500,19500,10500,16800,25800,16800,21000,30000,21000,31500,40500,31500,13500,22500,13500,21000,30000,21000,8400,17400,8400,12600,21600,12600,21000,30000,21000,31500,40500,31500,12000,21000,12000,18000,27000,18000],"empty":[4200,13200,4200,6300,15300,6300,10500,19500,10500,16800,25800,16800,6000,15000,6000,9300,18300,9300,8400,17400,8400,12600,21600,12600,21000,30000,21000,31500,40500,31500,12000,21000,12000,18000,27000,18000]};
  const files: QuoteFile[] = [];
  for (const pageSize of ['A4', 'A3'] as const) for (const color of ['bw', 'color', 'mixed'] as const) for (const sided of ['single', 'double'] as const) for (const service of [undefined, 'binding', 'file'] as const)
    files.push({ name: 'x.pdf', pages: 7, pageSize, color, sided, copies: 3, colorPages: color === 'mixed' ? [1, 4] : undefined, service });
  it.each(Object.keys(partners))('%s', (key) => {
    expect(files.map((f) => quotePrintOrder({ files: [f], partnerPricing: partners[key] }).subtotal)).toEqual(BEFORE[key]);
  });
});
