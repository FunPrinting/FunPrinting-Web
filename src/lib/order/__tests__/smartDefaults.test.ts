import { describe, expect, it } from 'vitest';
import { catalogForPartner } from '@/lib/catalog';
import { DEFAULT_OPTIONS, type PrintOptions } from '@/lib/order/files';
import {
  classifyImages,
  compactPages,
  defaultChips,
  documentDefaults,
  documentSuggestions,
  imageChoices,
  imageShape,
  shopCapabilities,
  suggestedBinding,
} from '@/lib/order/smartDefaults';
import type { PartnerPricing } from '@/lib/payments/quote';

const PRICING: PartnerPricing = {
  printing: {
    a4: { blackAndWhite: { singleSided: 2, doubleSided: 1.5 }, color: { singleSided: 10, doubleSided: 8 } },
  },
  binding: { spiral: 30, perfect: 60, staple: 10 },
};

const FULL_SERVICES = {
  printing: { enabled: true, supportsColor: true, supportsBlackAndWhite: true, supportsDoubleSided: true },
  binding: { enabled: true, types: { spiral: true, perfect: true, staple: true } },
  photo: { passport: true, idCard: true, miniPrints: true },
};

const products = (servicesOffered: unknown, pricing: PartnerPricing = PRICING) => catalogForPartner({ servicesOffered, pricing });
const full = shopCapabilities(products(FULL_SERVICES));
const opts = (over: Partial<PrintOptions> = {}): PrintOptions => ({ ...DEFAULT_OPTIONS, ...over });
const ids = (list: { id: string }[]) => list.map((s) => s.id);

describe('shopCapabilities', () => {
  it('reads duplex, colour, binding and photo products from the catalogue', () => {
    expect(full).toMatchObject({ known: true, duplex: true, color: true, photos: ['id_card_copy', 'passport_photo', 'mini_prints'] });
    expect(full.binding.map((b) => b.type)).toEqual(['spiral', 'perfect', 'staple']);
  });
  it('knows a B&W, single-sided shop without binding or photos', () => {
    const caps = shopCapabilities(products({ printing: { enabled: true, supportsColor: false, supportsDoubleSided: false } }));
    expect(caps).toMatchObject({ known: true, duplex: false, color: false, binding: [], photos: [] });
  });
  it('knows nothing without a catalogue', () => {
    expect(shopCapabilities(null).known).toBe(false);
    expect(shopCapabilities(undefined).known).toBe(false);
  });
  it('treats print products without a sides or colour option (older responses) as offering both', () => {
    const caps = shopCapabilities([{ id: 'print_a4', label: 'A4', description: '', unit: 'page', category: 'document', icon: 'FileText', fromPrice: 2, options: [] }]);
    expect(caps).toMatchObject({ duplex: true, color: true });
  });
});

describe('documentDefaults', () => {
  it('is the cheapest: A4, B&W, single-sided, 1 copy, no finishing', () => {
    expect(documentDefaults()).toMatchObject({ pageSize: 'A4', color: 'bw', sided: 'single', copies: 1, finishing: 'service', colorInput: '' });
  });
});

describe('documentSuggestions', () => {
  it('suggests nothing for 10 pages or fewer without colour', () => {
    expect(documentSuggestions({ pages: 10, options: opts() }, full, PRICING)).toEqual([]);
  });

  it('suggests both sides past 10 pages with the real saving', () => {
    // 12 × ₹2 = ₹24 single, 12 × ₹1.5 = ₹18 double
    const [s] = documentSuggestions({ pages: 12, options: opts() }, full, PRICING);
    expect(s).toMatchObject({ id: 'duplex', label: 'Print on both sides · save ₹6', priceDelta: -6, patch: { sided: 'double' } });
    expect(s.ariaLabel).toBe('Print on both sides, saves ₹6');
  });

  it('counts copies in the saving and says when both sides cost more', () => {
    expect(documentSuggestions({ pages: 12, options: opts({ copies: 2 }) }, full, PRICING)[0].label).toBe('Print on both sides · save ₹12');
    // Flat pricing charges 1.5× per double-sided page
    const flat = { perPageBW: 2, perPageColor: 10, binding: 30 };
    expect(documentSuggestions({ pages: 12, options: opts() }, full, flat)[0].label).toBe('Print on both sides · +₹12');
  });

  it('does not suggest both sides when the shop is single-sided or the file already is double-sided', () => {
    const single = shopCapabilities(products({ ...FULL_SERVICES, printing: { enabled: true, supportsColor: true, supportsDoubleSided: false } }));
    expect(ids(documentSuggestions({ pages: 12, options: opts() }, single, PRICING))).toEqual([]);
    expect(ids(documentSuggestions({ pages: 12, options: opts({ sided: 'double' }) }, full, PRICING))).toEqual([]);
  });

  it('suggests spiral binding past 40 pages, priced per copy', () => {
    const list = documentSuggestions({ pages: 41, options: opts({ copies: 2 }) }, full, PRICING);
    expect(ids(list)).toEqual(['duplex', 'binding']);
    expect(list[1]).toMatchObject({ label: 'Add spiral binding · ₹60', priceDelta: 60, patch: { finishing: 'binding', bindingType: 'spiral' } });
    expect(ids(documentSuggestions({ pages: 40, options: opts() }, full, PRICING))).toEqual(['duplex']);
  });

  it('suggests the cheapest offered binding when spiral is not offered', () => {
    const noSpiral = shopCapabilities(products({ ...FULL_SERVICES, binding: { enabled: true, types: { spiral: false, perfect: true, staple: true } } }));
    expect(suggestedBinding(noSpiral, PRICING)).toBe('staple');
    const s = documentSuggestions({ pages: 50, options: opts() }, noSpiral, PRICING).find((x) => x.id === 'binding');
    expect(s).toMatchObject({ label: 'Add stapling · ₹10', patch: { bindingType: 'staple' } });
  });

  it('does not suggest binding at a shop without binding or when it is already bound', () => {
    const noBinding = shopCapabilities(products({ printing: FULL_SERVICES.printing }));
    expect(ids(documentSuggestions({ pages: 60, options: opts() }, noBinding, PRICING))).toEqual(['duplex']);
    expect(ids(documentSuggestions({ pages: 60, options: opts({ finishing: 'binding', bindingType: 'spiral' }) }, full, PRICING))).toEqual(['duplex']);
  });

  it('uses the catalogue binding price while the pricing is unknown', () => {
    const s = documentSuggestions({ pages: 50, options: opts() }, full, null);
    expect(s.find((x) => x.id === 'binding')?.label).toBe('Add spiral binding · ₹30');
    expect(s.find((x) => x.id === 'duplex')?.label).toBe('Print on both sides');
  });

  it('suggests printing the detected colour pages in colour (mixed) with the extra cost', () => {
    // 3 pages at ₹10 instead of ₹2: +₹24
    const [s] = documentSuggestions({ pages: 8, options: opts(), colorPages: [1, 2, 3] }, full, PRICING);
    expect(s).toMatchObject({ id: 'color', label: '3 colour pages found · print in colour for ₹24', priceDelta: 24, patch: { color: 'mixed', colorInput: '1-3' } });
    expect(s.ariaLabel).toContain('costs ₹24 more');
  });

  it('switches the whole file to colour when every page is in colour', () => {
    const [s] = documentSuggestions({ pages: 2, options: opts(), colorPages: [1, 2] }, full, PRICING);
    expect(s).toMatchObject({ label: '2 colour pages found · print in colour · +₹16', patch: { color: 'color' } });
    const one = documentSuggestions({ pages: 1, options: opts(), colorPages: [1] }, full, PRICING)[0];
    expect(one.label).toBe('1 colour page found · print in colour · +₹8');
  });

  it('does not suggest colour at a B&W-only shop, without detected pages, or when already in colour', () => {
    const bwOnly = shopCapabilities(products({ printing: { enabled: true, supportsColor: false } }));
    expect(documentSuggestions({ pages: 3, options: opts(), colorPages: [1] }, bwOnly, PRICING)).toEqual([]);
    expect(documentSuggestions({ pages: 3, options: opts(), colorPages: [] }, full, PRICING)).toEqual([]);
    expect(documentSuggestions({ pages: 3, options: opts({ color: 'color' }), colorPages: [1] }, full, PRICING)).toEqual([]);
  });

  it('suggests nothing without a catalogue or for photo sheets', () => {
    expect(documentSuggestions({ pages: 50, options: opts(), colorPages: [1] }, shopCapabilities(null), PRICING)).toEqual([]);
    expect(documentSuggestions({ pages: 50, options: opts({ product: 'passport_photo' }) }, full, PRICING)).toEqual([]);
  });

  it('never applies anything by itself: defaults stay cheapest', () => {
    const o = opts();
    documentSuggestions({ pages: 60, options: o, colorPages: [1] }, full, PRICING);
    expect(o).toEqual(opts());
  });
});

describe('imageShape and classifyImages', () => {
  const ALL = ['id_card_copy', 'passport_photo', 'mini_prints'] as const;
  const id = { width: 856, height: 540 };
  const idPortrait = { width: 540, height: 856 };
  const passport = { width: 350, height: 450 };
  const a4 = { width: 2480, height: 3508 };
  const letter = { width: 3300, height: 2550 };
  const square = { width: 1000, height: 1000 };
  const wide = { width: 1920, height: 1080 };

  it('recognises ID card, passport and document shapes within the tolerances', () => {
    expect(imageShape(id)).toBe('id_card');
    expect(imageShape(idPortrait)).toBe('id_card');
    expect(imageShape({ width: 1585 * 1.07, height: 1000 })).toBe('id_card');
    expect(imageShape({ width: 1585 * 1.1, height: 1000 })).toBe('photo');
    expect(imageShape(passport)).toBe('passport');
    expect(imageShape({ width: 778 * 1.09, height: 1000 })).toBe('passport');
    expect(imageShape({ width: 450, height: 350 })).not.toBe('passport');
    expect(imageShape(a4)).toBe('document');
    expect(imageShape({ width: 3508, height: 2480 })).toBe('document');
    expect(imageShape(letter)).toBe('document');
    expect(imageShape(square)).toBe('photo');
  });

  it('1 ID-card image → ID card; 2 → ID card front and back', () => {
    expect(classifyImages([id], ALL)).toEqual(['id_card_copy']);
    expect(classifyImages([id, idPortrait], ALL)).toEqual(['id_card_copy', 'id_card_copy']);
  });

  it('1 passport-shaped image → passport photos; 2 passport-shaped → document', () => {
    expect(classifyImages([passport], ALL)).toEqual(['passport_photo']);
    expect(classifyImages([passport, passport], ALL)).toEqual(['document', 'document']);
  });

  it('3 or more photos → mini prints', () => {
    expect(classifyImages([square, wide, passport], ALL)).toEqual(['mini_prints', 'mini_prints', 'mini_prints']);
  });

  it('1–2 other photos → print as document (no plain photo print product)', () => {
    expect(classifyImages([square], ALL)).toEqual(['document']);
    expect(classifyImages([square, wide], ALL)).toEqual(['document', 'document']);
  });

  it('a document-shaped photo → print as document, even in a batch', () => {
    expect(classifyImages([a4], ALL)).toEqual(['document']);
    expect(classifyImages([a4, square, wide, id], ALL)).toEqual(['document', 'mini_prints', 'mini_prints', 'mini_prints']);
  });

  it('falls back to document when the shop does not offer the product, or the size is unknown', () => {
    expect(classifyImages([id], ['passport_photo'])).toEqual(['document']);
    expect(classifyImages([passport], [])).toEqual(['document']);
    expect(classifyImages([square, wide, id], ['id_card_copy'])).toEqual(['document', 'document', 'document']);
    expect(classifyImages([null], ALL)).toEqual(['document']);
  });

  it('offers chips only for the shop’s photo products, then "Print as document"', () => {
    expect(imageChoices(ALL)).toEqual(['id_card_copy', 'passport_photo', 'mini_prints', 'document']);
    expect(imageChoices(['passport_photo'])).toEqual(['passport_photo', 'document']);
    expect(imageChoices([])).toEqual(['document']);
  });
});

describe('chips and page lists', () => {
  it('shows the defaults as chips', () => {
    expect(defaultChips({ ...opts(), pages: 12 })).toEqual(['A4', 'B&W', '1-sided', '12 pages']);
    expect(defaultChips({ ...opts({ sided: 'double', color: 'color', copies: 2, finishing: 'binding', bindingType: 'spiral' }), pages: 1 })).toEqual(['A4', 'Colour', '2-sided', '1 page', '2 copies', 'Spiral binding']);
  });
  it('compacts page lists into ranges', () => {
    expect(compactPages([7, 1, 2, 3, 9, 10])).toBe('1-3, 7, 9-10');
    expect(compactPages([])).toBe('');
  });
});
