import { describe, expect, it } from 'vitest';
import { catalogForPartner } from '@/lib/catalog';
import { mergeServicesOffered, partnerPricingSchema, servicesOfferedSchema } from '@/lib/partnerCatalogSettings';
import { changedSections, parsePrice, previewPartner, pricesFor, servicesFormFrom, servicesPayload, validateServicesForm, type ServicesForm } from '@/lib/partnerServicesForm';
import Partner from '@/models/Partner';

const edit = (form: ServicesForm, fn: (f: ServicesForm) => void): ServicesForm => {
  const next = structuredClone(form);
  fn(next);
  return next;
};

describe('servicesFormFrom', () => {
  it('starts a new shop with the default services and the model default prices', () => {
    const form = servicesFormFrom({});
    expect(form.services.printing).toEqual({ enabled: true, maxPaperSize: 'a4', supportsColor: true, supportsBlackAndWhite: true, supportsDoubleSided: false });
    expect(form.services.photo).toEqual({ passport: false, idCard: false, miniPrints: false });
    expect(form.prices['printing.a4.color.singleSided']).toBe('5');
    expect(form.prices['photo.passportSheet']).toBe('50');
    expect(form.prices['binding.spiral']).toBe('30');
  });

  it('prefills the same prices as a freshly created Partner document', () => {
    const doc = new Partner({}).toObject() as { pricing: unknown; servicesOffered: unknown };
    expect(servicesFormFrom(doc)).toEqual(servicesFormFrom({}));
  });

  it('shows the rate customers pay for old shops (flat binding, legal from A4, invalid → empty)', () => {
    const form = servicesFormFrom({
      pricing: { binding: 25, printing: { a4: { blackAndWhite: { singleSided: 3, doubleSided: 4 }, color: { singleSided: null, doubleSided: 9 } } } },
    });
    expect(form.prices['binding.perfect']).toBe('25');
    expect(form.prices['printing.legal.blackAndWhite.singleSided']).toBe('3');
    expect(form.prices['printing.a4.color.singleSided']).toBe('');
  });
});

describe('pricesFor', () => {
  it('lists only the printing combinations that apply', () => {
    const s = servicesFormFrom({}).services;
    expect(pricesFor('printing', s)).toEqual([
      'printing.a4.blackAndWhite.singleSided',
      'printing.a4.color.singleSided',
      'printing.legal.blackAndWhite.singleSided',
      'printing.legal.color.singleSided',
    ]);
    s.printing.maxPaperSize = 'letter';
    s.printing.supportsColor = false;
    s.printing.supportsDoubleSided = true;
    expect(pricesFor('printing', s)).toEqual(['printing.a4.blackAndWhite.singleSided', 'printing.a4.blackAndWhite.doubleSided']);
    s.printing.maxPaperSize = 'a3';
    expect(pricesFor('printing', s)).toHaveLength(6);
    s.printing.enabled = false;
    expect(pricesFor('printing', s)).toEqual([]);
  });

  it('follows each switch for the other services', () => {
    const s = servicesFormFrom({}).services;
    expect(pricesFor('photo', s)).toEqual([]);
    s.photo.passport = true;
    s.photo.miniPrints = true;
    expect(pricesFor('photo', s)).toEqual(['photo.passportSheet', 'photo.miniPrintSheet']);
    s.lamination = { enabled: true, maxSize: 'a3' };
    expect(pricesFor('lamination', s)).toEqual(['lamination.a4', 'lamination.a3']);
    s.binding = { enabled: true, types: { spiral: false, perfect: true, staple: true } };
    expect(pricesFor('binding', s)).toEqual(['binding.perfect', 'binding.staple']);
    s.photocopying = { enabled: true, supportsColor: false };
    expect(pricesFor('photocopying', s)).toEqual(['photocopying.blackAndWhite']);
  });
});

describe('validation', () => {
  it('parses prices between ₹0 and ₹1,00,000', () => {
    expect(parsePrice(' 0 ')).toEqual({ value: 0 });
    expect(parsePrice('12.5')).toEqual({ value: 12.5 });
    expect(parsePrice('')).toEqual({ error: 'Enter a price' });
    expect(parsePrice('abc')).toEqual({ error: 'Enter a number' });
    expect(parsePrice('-1')).toEqual({ error: 'Must be ₹0 or more' });
    expect(parsePrice('100001')).toHaveProperty('error');
    expect(parsePrice('100000')).toEqual({ value: 100000 });
  });

  it('needs prices only for services that are on', () => {
    const form = edit(servicesFormFrom({}), (f) => {
      f.prices['photo.passportSheet'] = '';
      f.prices['printing.a4.color.singleSided'] = '-2';
    });
    expect(validateServicesForm(form)).toEqual({ 'printing.a4.color.singleSided': 'Must be ₹0 or more' });
    const on = edit(form, (f) => (f.services.photo.passport = true));
    expect(validateServicesForm(on)['photo.passportSheet']).toBe('Enter a price');
  });

  it('refuses printing with no colour mode and binding with no type', () => {
    const form = edit(servicesFormFrom({}), (f) => {
      f.services.printing.supportsBlackAndWhite = false;
      f.services.printing.supportsColor = false;
      f.services.binding.enabled = true;
    });
    const errors = validateServicesForm(form);
    expect(errors.printing).toBeTruthy();
    expect(errors.binding).toBeTruthy();
  });
});

describe('servicesPayload', () => {
  const saved = servicesFormFrom({});

  it('is null when nothing changed, or only hidden prices changed', () => {
    expect(servicesPayload(saved, structuredClone(saved))).toBeNull();
    expect(servicesPayload(saved, edit(saved, (f) => (f.prices['photo.idCardSheet'] = '99')))).toBeNull();
    expect(servicesPayload(saved, edit(saved, (f) => (f.prices['scanning'] = '5.0')))).toBeNull();
  });

  it('sends only the changed section, with its switches and every price that applies', () => {
    const form = edit(saved, (f) => {
      f.services.photo.passport = true;
      f.services.photo.idCard = true;
      f.prices['photo.passportSheet'] = '60';
    });
    expect(changedSections(saved, form)).toEqual(['photo']);
    const payload = servicesPayload(saved, form);
    expect(payload).toEqual({
      servicesOffered: { photo: { passport: true, idCard: true, miniPrints: false } },
      pricing: { photo: { passportSheet: 60, idCardSheet: 10 } },
    });
    expect(servicesOfferedSchema.safeParse(payload!.servicesOffered).success).toBe(true);
    expect(partnerPricingSchema.safeParse(payload!.pricing).success).toBe(true);
    expect(mergeServicesOffered({}, payload!.servicesOffered!).photo).toEqual({ passport: true, idCard: true, miniPrints: false });
  });

  it('sends a price change on its own section and no pricing for a service switched off', () => {
    const form = edit(saved, (f) => {
      f.prices['printing.a4.blackAndWhite.singleSided'] = '1.5';
      f.services.printing.supportsDoubleSided = true;
      f.services.lamination.enabled = false;
    });
    const payload = servicesPayload(saved, form)!;
    expect(Object.keys(payload.servicesOffered!)).toEqual(['printing']);
    expect(payload.pricing).toEqual({
      printing: {
        a4: { blackAndWhite: { singleSided: 1.5, doubleSided: 3 }, color: { singleSided: 5, doubleSided: 8 } },
        legal: { blackAndWhite: { singleSided: 2, doubleSided: 3 }, color: { singleSided: 5, doubleSided: 8 } },
      },
    });
    expect(partnerPricingSchema.safeParse(payload.pricing).success).toBe(true);

    const off = servicesPayload(saved, edit(saved, (f) => (f.services.printing.enabled = false)))!;
    expect(off).toEqual({ servicesOffered: { printing: { ...saved.services.printing, enabled: false } } });
  });

  it('never sends delivery or customServices', () => {
    const s = servicesFormFrom({ servicesOffered: { delivery: { enabled: true }, customServices: [{ name: 'Fax', enabled: true, priceUnit: 'per_item' }] } });
    const all = edit(s, (f) => {
      f.services.scanning.enabled = true;
      f.services.binding = { enabled: true, types: { spiral: true, perfect: false, staple: false } };
    });
    const payload = servicesPayload(s, all)!;
    expect(Object.keys(payload.servicesOffered!).sort()).toEqual(['binding', 'scanning']);
    expect(payload.pricing).toEqual({ binding: { spiral: 30 }, scanning: 5 });
  });
});

describe('previewPartner', () => {
  it('counts the products customers would see, leaving out ones without a valid price', () => {
    const form = edit(servicesFormFrom({}), (f) => {
      f.services.photo = { passport: true, idCard: true, miniPrints: false };
      f.prices['photo.idCardSheet'] = '';
    });
    expect(catalogForPartner(previewPartner(form)).map((p) => p.id)).toEqual(['print_a4', 'print_legal', 'passport_photo']);
  });
});
