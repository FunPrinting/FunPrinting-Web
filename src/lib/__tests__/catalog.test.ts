import { describe, expect, it } from 'vitest';
import * as lucide from 'lucide-react';
import { catalogForPartner, defaultBindingType, isOptionAllowed, PRODUCTS, printableSizes, resolveServicesOffered, type CatalogFileOptions } from '@/lib/catalog';

const everything = {
  printing: { enabled: true, maxPaperSize: 'a3', supportsColor: true, supportsBlackAndWhite: true, supportsDoubleSided: true },
  binding: { enabled: true, types: { spiral: true, perfect: true, staple: true } },
  lamination: { enabled: true, maxSize: 'a3' },
  plasticFiles: { enabled: true },
  photo: { passport: true, idCard: true, miniPrints: true },
};
const pricing = {
  printing: {
    a4: { blackAndWhite: { singleSided: 2, doubleSided: 1.5 }, color: { singleSided: 5, doubleSided: 8 } },
    a3: { blackAndWhite: { singleSided: 4, doubleSided: 6 }, color: { singleSided: 10, doubleSided: 15 } },
  },
  binding: { spiral: 30, perfect: 50, staple: 10 },
  lamination: { a4: 20, a3: 40 },
  plasticFiles: 12,
  photo: { passportSheet: 60, idCardSheet: 8 },
};
const opts = (o: Partial<CatalogFileOptions> = {}): CatalogFileOptions => ({ pageSize: 'A4', color: 'bw', sided: 'single', ...o });
const ids = (p: Parameters<typeof catalogForPartner>[0]) => catalogForPartner(p).map((x) => x.id);

describe('PRODUCTS', () => {
  it('has the stable ids, and every icon is a lucide-react icon', () => {
    expect(PRODUCTS.map((p) => p.id)).toEqual([
      'print_a4', 'print_a3', 'print_legal', 'binding_spiral', 'binding_perfect', 'binding_staple',
      'lamination', 'plastic_file', 'passport_photo', 'id_card_copy', 'mini_prints',
    ]);
    for (const p of PRODUCTS) expect((lucide as Record<string, unknown>)[p.icon], p.icon).toBeDefined();
  });
});

describe('catalogForPartner', () => {
  it('lists every product at a shop that offers everything, with from-prices', () => {
    const c = catalogForPartner({ servicesOffered: everything, pricing });
    expect(c.map((p) => [p.id, p.fromPrice])).toEqual([
      ['print_a4', 1.5], // cheapest offered combination (double-sided B&W here)
      ['print_a3', 4],
      ['print_legal', 1.5], // no Legal prices: the shop's A4 rates
      ['binding_spiral', 30],
      ['binding_perfect', 50],
      ['binding_staple', 10],
      ['lamination', 20],
      ['plastic_file', 12],
      ['passport_photo', 60],
      ['id_card_copy', 8],
      ['mini_prints', 15], // not set: the default
    ]);
    expect(c[0]).toMatchObject({ label: 'A4 printing', unit: 'page', category: 'document', icon: 'FileText' });
    expect(c.find((p) => p.id === 'passport_photo')).toMatchObject({ unit: 'sheet', category: 'photo' });
  });
  it('hides products the shop has not switched on', () => {
    expect(ids({ servicesOffered: { ...everything, binding: { enabled: true, types: { spiral: true, perfect: false } } }, pricing })).not.toContain('binding_perfect');
    expect(ids({ servicesOffered: { ...everything, binding: { enabled: false, types: { spiral: true } } }, pricing }).filter((i) => i.startsWith('binding'))).toEqual([]);
    expect(ids({ servicesOffered: { ...everything, photo: { passport: true } }, pricing })).not.toContain('id_card_copy');
    expect(ids({ servicesOffered: { ...everything, lamination: { enabled: false } }, pricing })).not.toContain('lamination');
    expect(ids({ servicesOffered: { ...everything, printing: { ...everything.printing, maxPaperSize: 'a4' } }, pricing })).not.toContain('print_a3');
    expect(ids({ servicesOffered: { ...everything, printing: { ...everything.printing, enabled: false } }, pricing })).not.toContain('print_a4');
  });
  it('an old shop without servicesOffered gets the defaults: A4 and Legal printing only', () => {
    expect(ids({ pricing: { perPageBW: 2, perPageColor: 10, binding: 30 } })).toEqual(['print_a4', 'print_legal']);
    expect(catalogForPartner({ pricing: { perPageBW: 2, perPageColor: 10 } })[0].fromPrice).toBe(2);
  });
  it('old boolean sections and colour/A3 printers still count', () => {
    expect(ids({ servicesOffered: { binding: true }, pricing: { binding: 25 } })).toEqual(expect.arrayContaining(['binding_spiral', 'binding_perfect', 'binding_staple']));
    expect(ids({ servicesOffered: {}, supportedPrinters: [{ isColor: false, paperSizes: ['A4', 'A3'] }] })).toContain('print_a3');
  });
  it('narrows options to what the shop offers', () => {
    const bwOnly = catalogForPartner({ servicesOffered: { printing: { enabled: true, supportsColor: false, supportsBlackAndWhite: true, supportsDoubleSided: false } } });
    const a4 = bwOnly.find((p) => p.id === 'print_a4')!;
    expect(a4.options.find((o) => o.key === 'color')).toMatchObject({ choices: [{ value: 'bw' }], default: 'bw' });
    expect(a4.options.find((o) => o.key === 'sided')).toMatchObject({ choices: [{ value: 'single' }] });
  });
  it('leaves out a product whose price is invalid', () => {
    expect(ids({ servicesOffered: everything, pricing: { ...pricing, plasticFiles: null } })).not.toContain('plastic_file');
    expect(ids({ servicesOffered: everything, pricing: { ...pricing, photo: { passportSheet: -1 } } })).not.toContain('passport_photo');
  });
  it('returns JSON-safe data only (no functions or requires flags)', () => {
    const c = catalogForPartner({ servicesOffered: everything, pricing });
    expect(JSON.parse(JSON.stringify(c))).toEqual(c);
    expect(Object.keys(c[0]).sort()).toEqual(['category', 'description', 'fromPrice', 'icon', 'id', 'label', 'options', 'unit']);
  });
});

describe('isOptionAllowed', () => {
  const a4Shop = { servicesOffered: { printing: { enabled: true, maxPaperSize: 'a4', supportsColor: true, supportsBlackAndWhite: true, supportsDoubleSided: true } } };
  it('paper sizes follow maxPaperSize; Legal is allowed at A4 and A3 shops', () => {
    expect(printableSizes('a3')).toEqual(['A4', 'A3', 'Legal']);
    expect(printableSizes('a4')).toEqual(['A4', 'Legal']);
    expect(printableSizes('letter')).toEqual(['A4']);
    expect(isOptionAllowed(a4Shop, opts({ pageSize: 'A3' }))).toEqual({ ok: false, reason: 'This shop cannot print A3. Choose another size or shop.' });
    expect(isOptionAllowed(a4Shop, opts({ pageSize: 'Legal' }))).toEqual({ ok: true });
    expect(isOptionAllowed({ servicesOffered: everything }, opts({ pageSize: 'A3' }))).toEqual({ ok: true });
  });
  it('colour, B&W, mixed and double-sided need the shop to support them', () => {
    const bw = { servicesOffered: { printing: { enabled: true, supportsColor: false, supportsBlackAndWhite: true, supportsDoubleSided: false } } };
    expect(isOptionAllowed(bw, opts({ color: 'color' }))).toMatchObject({ ok: false, reason: 'This shop prints in black & white only' });
    expect(isOptionAllowed(bw, opts({ color: 'mixed' }))).toMatchObject({ ok: false });
    expect(isOptionAllowed(bw, opts({ sided: 'double' }))).toMatchObject({ ok: false, reason: 'This shop does not print double-sided' });
    const colourOnly = { servicesOffered: { printing: { enabled: true, supportsColor: true, supportsBlackAndWhite: false } } };
    expect(isOptionAllowed(colourOnly, opts())).toMatchObject({ ok: false, reason: 'This shop prints in colour only' });
    expect(isOptionAllowed({ servicesOffered: { printing: { enabled: false } } }, opts())).toMatchObject({ ok: false });
  });
  it('binding: the type must be enabled; without a type the shop’s first one is used', () => {
    const spiralOnly = { servicesOffered: { binding: { enabled: true, types: { spiral: true, perfect: false, staple: false } } } };
    expect(isOptionAllowed(spiralOnly, opts({ service: 'binding', bindingType: 'perfect' }))).toEqual({ ok: false, reason: 'This shop does not offer perfect binding' });
    expect(isOptionAllowed(spiralOnly, opts({ service: 'binding', bindingType: 'spiral' }))).toEqual({ ok: true });
    expect(isOptionAllowed(spiralOnly, opts({ service: 'binding' }))).toEqual({ ok: true });
    expect(isOptionAllowed({}, opts({ service: 'binding' }))).toEqual({ ok: false, reason: 'This shop does not offer binding' });
    expect(isOptionAllowed({ servicesOffered: { binding: { enabled: true, types: {} } } }, opts({ service: 'binding' }))).toMatchObject({ ok: false });
    expect(defaultBindingType({ servicesOffered: { binding: { enabled: true, types: { perfect: true, staple: true } } } })).toBe('staple');
  });
  it('lamination, plastic file and photo products must be enabled', () => {
    expect(isOptionAllowed({}, opts({ lamination: true }))).toMatchObject({ ok: false, reason: 'This shop does not offer lamination' });
    expect(isOptionAllowed({ servicesOffered: { lamination: { enabled: true, maxSize: 'a4' } } }, opts({ lamination: true, pageSize: 'Legal' }))).toMatchObject({ ok: false });
    expect(isOptionAllowed({ servicesOffered: everything }, opts({ lamination: true, pageSize: 'Legal' }))).toEqual({ ok: true });
    expect(isOptionAllowed({}, opts({ plasticFile: true }))).toMatchObject({ ok: false, reason: 'This shop does not offer plastic files' });
    expect(isOptionAllowed({ servicesOffered: { photo: { passport: true } } }, opts({ product: 'id_card_copy' }))).toEqual({ ok: false, reason: 'This shop does not offer id card copy' });
    expect(isOptionAllowed({ servicesOffered: { photo: { passport: true } } }, opts({ product: 'passport_photo', perSheet: 8 }))).toEqual({ ok: true });
    expect(isOptionAllowed({ servicesOffered: { photo: { passport: true } } }, opts({ product: 'passport_photo', perSheet: 5 }))).toMatchObject({ ok: false });
    expect(isOptionAllowed({ servicesOffered: everything }, opts({ product: 'passport_photo', service: 'binding' }))).toMatchObject({ ok: false });
  });
  it('photo products do not need printing options the shop lacks', () => {
    const photoOnly = { servicesOffered: { printing: { enabled: false }, photo: { miniPrints: true } } };
    expect(isOptionAllowed(photoOnly, opts({ product: 'mini_prints', color: 'color' }))).toEqual({ ok: true });
  });
  it('resolveServicesOffered fills missing fields with defaults', () => {
    expect(resolveServicesOffered(undefined)).toMatchObject({ printing: { enabled: true, maxPaperSize: 'a4', supportsDoubleSided: false }, photo: { passport: false, idCard: false, miniPrints: false } });
  });
});
