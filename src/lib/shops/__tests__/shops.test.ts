import { describe, expect, it } from 'vitest';
import { generateShopCode, normaliseShopCode, SHOP_CODE_ALPHABET, SHOP_CODE_LENGTH, SHOP_CODE_PATTERN } from '@/lib/shops/code';
import { catalogForPartner, catalogForShop, effectiveShopServices, resolveServicesOffered, shopServicesViolations } from '@/lib/catalog';
import { shopUrl, DEFAULT_SHOP_LINK_BASE } from '@/lib/shops/links';
import { firstShopFromPartner } from '@/lib/shops/firstShop';
import { presetForProduct } from '@/lib/order/productPreset';

describe('shop codes', () => {
  it('are 6 characters from the alphabet without look-alikes', () => {
    expect(SHOP_CODE_ALPHABET).toBe('23456789ABCDEFGHJKMNPQRSTUVWXYZ');
    for (const ch of ['0', '1', 'O', 'I', 'L']) expect(SHOP_CODE_ALPHABET).not.toContain(ch);
    for (let i = 0; i < 2000; i++) {
      const code = generateShopCode();
      expect(code).toHaveLength(SHOP_CODE_LENGTH);
      expect(code).toMatch(SHOP_CODE_PATTERN);
    }
  });
  it('are practically unique and use the whole alphabet', () => {
    const codes = new Set(Array.from({ length: 5000 }, generateShopCode));
    // 6 characters from the alphabet: a repeat in 5,000 is rare but possible (about 1 in 100
    // runs); createShopWithCode retries on a taken code, so only near-uniqueness matters here
    expect(codes.size).toBeGreaterThan(4990);
    const seen = new Set([...codes].join(''));
    expect(seen.size).toBe(SHOP_CODE_ALPHABET.length);
  });
  it('normalises codes from links and refuses anything else', () => {
    expect(normaliseShopCode(' ab3dex ')).toBe('AB3DEX');
    expect(normaliseShopCode('AB0DEX')).toBeNull(); // 0 is not in the alphabet
    expect(normaliseShopCode('ABCDE')).toBeNull();
    expect(normaliseShopCode('ABCDEFG')).toBeNull();
    expect(normaliseShopCode('{"$ne":1}')).toBeNull();
    expect(normaliseShopCode(undefined)).toBeNull();
  });
});

describe('shop links', () => {
  it('default to the public store and follow NEXT_PUBLIC_SHOP_LINK_BASE', ({ onTestFinished }) => {
    const before = process.env.NEXT_PUBLIC_SHOP_LINK_BASE;
    onTestFinished(() => {
      if (before === undefined) delete process.env.NEXT_PUBLIC_SHOP_LINK_BASE;
      else process.env.NEXT_PUBLIC_SHOP_LINK_BASE = before;
    });
    delete process.env.NEXT_PUBLIC_SHOP_LINK_BASE;
    expect(shopUrl('AB3DEX')).toBe(`${DEFAULT_SHOP_LINK_BASE}/s/AB3DEX`);
    process.env.NEXT_PUBLIC_SHOP_LINK_BASE = 'https://www.funprinting.store/';
    expect(shopUrl('AB3DEX')).toBe('https://www.funprinting.store/s/AB3DEX');
  });
});

const partner = {
  servicesOffered: {
    printing: { enabled: true, maxPaperSize: 'a3', supportsColor: true, supportsBlackAndWhite: true, supportsDoubleSided: true },
    binding: { enabled: true, types: { spiral: true, perfect: false, staple: true } },
    lamination: { enabled: true, maxSize: 'a3' },
    photo: { passport: true, idCard: false, miniPrints: false },
  },
  pricing: { printing: { a4: { blackAndWhite: { singleSided: 2, doubleSided: 3 }, color: { singleSided: 5, doubleSided: 8 } }, a3: { blackAndWhite: { singleSided: 4, doubleSided: 6 }, color: { singleSided: 10, doubleSided: 15 } } }, binding: { spiral: 30, staple: 10 }, lamination: { a4: 20, a3: 40 }, photo: { passportSheet: 60 } },
};

describe('services per shop (limited to the partner’s)', () => {
  it('a shop without switches offers exactly what the partner offers', () => {
    expect(effectiveShopServices(partner, {})).toEqual(resolveServicesOffered(partner.servicesOffered));
    expect(effectiveShopServices(partner, null)).toEqual(resolveServicesOffered(partner.servicesOffered));
    expect(catalogForShop(partner, {})).toEqual(catalogForPartner(partner));
  });
  it('a shop can switch services off and use smaller sizes', () => {
    const s = effectiveShopServices(partner, { services: { printing: { supportsColor: false, maxPaperSize: 'a4' }, binding: { types: { staple: false } }, photo: { passport: false }, lamination: { maxSize: 'a4' } } });
    expect(s.printing).toMatchObject({ enabled: true, supportsColor: false, supportsBlackAndWhite: true, maxPaperSize: 'a4' });
    expect(s.binding.types).toEqual({ spiral: true, perfect: false, staple: false });
    expect(s.photo.passport).toBe(false);
    expect(s.lamination.maxSize).toBe('a4');
    const ids = catalogForShop(partner, { services: { printing: { maxPaperSize: 'a4' }, photo: { passport: false } } }).map((p) => p.id);
    expect(ids).not.toContain('print_a3');
    expect(ids).not.toContain('passport_photo');
    expect(ids).toContain('print_a4');
  });
  it('a shop can never offer more than its partner', () => {
    const s = effectiveShopServices(partner, { services: { binding: { types: { perfect: true } }, photo: { idCard: true, miniPrints: true }, scanning: { enabled: true } } });
    expect(s.binding.types.perfect).toBe(false);
    expect(s.photo).toEqual({ passport: true, idCard: false, miniPrints: false });
    expect(s.scanning.enabled).toBe(false);
    const a4Partner = { ...partner, servicesOffered: { ...partner.servicesOffered, printing: { ...partner.servicesOffered.printing, maxPaperSize: 'a4' } } };
    expect(effectiveShopServices(a4Partner, { services: { printing: { maxPaperSize: 'a3' } } }).printing.maxPaperSize).toBe('a4');
  });
  it('a colour printer on the partner profile does not switch colour back on at a B&W shop', () => {
    const withPrinters = { ...partner, supportedPrinters: [{ isColor: true, paperSizes: ['A4', 'A3'] }] };
    const products = catalogForShop(withPrinters, { services: { printing: { supportsColor: false, maxPaperSize: 'a4' } } });
    const a4 = products.find((p) => p.id === 'print_a4')!;
    expect(a4.options.find((o) => o.key === 'color')).toMatchObject({ choices: [{ value: 'bw' }] });
    expect(products.map((p) => p.id)).not.toContain('print_a3');
  });
  it('shopServicesViolations lists every switch the partner does not offer', () => {
    expect(shopServicesViolations(partner, { printing: { supportsColor: false }, binding: { types: { spiral: true } } })).toEqual([]);
    const v = shopServicesViolations(partner, { binding: { types: { perfect: true } }, photo: { idCard: true }, scanning: { enabled: true }, customServices: [{ name: 'Xerox', enabled: true }] });
    expect(v).toHaveLength(4);
    expect(v[0]).toMatch(/^binding\.types\.perfect/);
    const a4Partner = { servicesOffered: { printing: { enabled: true, maxPaperSize: 'a4' } } };
    expect(shopServicesViolations(a4Partner, { printing: { maxPaperSize: 'a3' } })[0]).toMatch(/maxPaperSize/);
    expect(shopServicesViolations(a4Partner, { lamination: { maxSize: 'a3' } }).join()).toMatch(/lamination/);
  });
});

describe('shop 1 from the partner profile', () => {
  it('copies name, location, address and first phone; stores no switches (follows the partner)', () => {
    const s = firstShopFromPartner({ _id: 'p1', businessName: ' Campus Prints ', location: { type: 'Point', coordinates: [77.1, 28.6] }, address: { street: 'Main', city: 'Delhi', state: 'DL', zipCode: '110001' }, phoneNumbers: ['9876543210', '1'], });
    expect(s).toEqual({ partnerId: 'p1', name: 'Campus Prints', location: { type: 'Point', coordinates: [77.1, 28.6] }, address: { street: 'Main', city: 'Delhi', state: 'DL', zipCode: '110001' }, phone: '9876543210', isActive: true, autoCreated: true });
  });
  it('leaves out an invalid location', () => {
    expect(firstShopFromPartner({ _id: 'p', businessName: 'X', location: { type: 'Point', coordinates: [] } })).not.toHaveProperty('location');
    expect(firstShopFromPartner({ _id: 'p', businessName: 'X', location: { type: 'Point', coordinates: [500, 0] } })).not.toHaveProperty('location');
  });
});

describe('/order?product= presets', () => {
  it('maps catalogue products to file options', () => {
    expect(presetForProduct('print_a3')).toEqual({ pageSize: 'A3' });
    expect(presetForProduct('binding_spiral')).toEqual({ finishing: 'binding', bindingType: 'spiral' });
    expect(presetForProduct('passport_photo')).toEqual({ product: 'passport_photo', perSheet: 8 });
    expect(presetForProduct('plastic_file')).toEqual({ finishing: 'file', plasticFile: true });
    expect(presetForProduct('nope')).toBeNull();
    expect(presetForProduct(null)).toBeNull();
  });
});
