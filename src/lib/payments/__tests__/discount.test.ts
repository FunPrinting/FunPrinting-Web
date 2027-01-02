import { describe, expect, it } from 'vitest';
import { discountBadge, formatRupeesShort } from '@/lib/order/discountBadge';
import { discountedTotals, firstOrderDiscount, firstOrderDiscountPercent, sharesWithDiscount, FIRST_ORDER_DISCOUNT_CAP_PAISE } from '@/lib/payments/discount';
import { PARTNER_SHARE_PERCENT, partnerShareOf, orderPartnerShare } from '@/lib/payments/money';
import { guestFormErrors, guestSchema, normaliseIndianPhone } from '@/lib/guest/validation';
describe('discountBadge', () => {
  it.each([
    [120, false, '10% off'], // ₹1.20
    [600, false, '10% off'], // ₹6
    [1000, false, 'Save ₹10'],
    [2500, false, 'Save ₹25'],
    [3000, true, 'Save ₹30'], // capped
    [1250, false, 'Save ₹12.50'],
  ])('%i paise (capped %s) → %s', (paise, capped, expected) => {
    expect(discountBadge(paise, 10, capped)).toBe(expected);
  });
  it('a cap always shows the rupee amount, even when it is small', () => {
    expect(discountBadge(500, 10, true)).toBe('Save ₹5');
  });
  it('no discount, no badge', () => {
    expect(discountBadge(0, 10, false)).toBeNull();
  });
  it('formats whole rupees without .00', () => {
    expect(formatRupeesShort(3000)).toBe('₹30');
    expect(formatRupeesShort(9180)).toBe('₹91.80');
  });
});
describe('first-order discount math', () => {
  it('percent is the platform cut', () => {
    expect(firstOrderDiscountPercent()).toBe(100 - PARTNER_SHARE_PERCENT);
    expect(firstOrderDiscountPercent(85)).toBe(15);
  });
  it('is 10% of the printing, delivery excluded', () => {
    // ₹100 printing + ₹40 courier delivery → ₹10 off
    expect(firstOrderDiscount({ subtotal: 14000, delivery: 4000 })).toEqual({ amountPaise: 1000, percent: 10, capped: false });
  });
  it('is capped at ₹30', () => {
    expect(firstOrderDiscount({ subtotal: 50000 })).toEqual({ amountPaise: FIRST_ORDER_DISCOUNT_CAP_PAISE, percent: 10, capped: true });
  });
  it('rounds to whole paise', () => {
    expect(firstOrderDiscount({ subtotal: 1234 }).amountPaise).toBe(123);
    expect(firstOrderDiscount({ subtotal: 1236 }).amountPaise).toBe(124);
    // 123.5 would round up, but the 90% share rounds up too: clamped so the platform share stays ≥ 0
    expect(firstOrderDiscount({ subtotal: 1235 }).amountPaise).toBe(123);
  });
  it('charges the fee on the discounted subtotal', () => {
    // ₹50 − ₹5 = ₹45 → fee 3% = ₹1.35 → ₹46.35
    expect(discountedTotals(5000, 500)).toEqual({ subtotal: 4500, fee: 135, total: 4635, discount: 500, fullSubtotal: 5000 });
  });
  it('keeps the partner share on the full printing and the platform share ≥ 0', () => {
    const subtotal = 10000;
    const d = firstOrderDiscount({ subtotal });
    const t = discountedTotals(subtotal, d.amountPaise);
    const shares = sharesWithDiscount({ subtotal: t.subtotal, discount: t.discount, delivery: 0, deliveryByShop: false, routed: true });
    expect(shares.partnerShare).toBe(partnerShareOf({ subtotal, delivery: 0, deliveryByShop: false }));
    expect(shares.partnerShare).toBe(9000);
    expect(shares.platformShare).toBe(0);
  });
  it('clamps so rounding or a creator share never makes the platform share negative', () => {
    // 5 paise: 10% → 1 (rounded up), 90% → 5 (rounded up): only 0 can be given
    expect(firstOrderDiscount({ subtotal: 5 }).amountPaise).toBe(0);
    expect(firstOrderDiscount({ subtotal: 10000, creatorShare: 600 })).toEqual({ amountPaise: 400, percent: 10, capped: true });
    for (let s = 1; s < 3000; s += 7) {
      const d = firstOrderDiscount({ subtotal: s });
      const t = discountedTotals(s, d.amountPaise);
      expect(sharesWithDiscount({ subtotal: t.subtotal, discount: t.discount, delivery: 0, deliveryByShop: false, routed: true }).platformShare).toBeGreaterThanOrEqual(0);
    }
  });
  it('shop delivery: the shop keeps all of its delivery fee', () => {
    const d = firstOrderDiscount({ subtotal: 12000, delivery: 2000, deliveryByShop: true });
    expect(d.amountPaise).toBe(1000);
    const t = discountedTotals(12000, d.amountPaise);
    expect(sharesWithDiscount({ subtotal: t.subtotal, discount: t.discount, delivery: 2000, deliveryByShop: true, routed: true })).toEqual({ partnerShare: 11000, platformShare: 0 });
  });
  it('orderPartnerShare adds the discount back', () => {
    expect(orderPartnerShare({ amount: 90, discount: { amountPaise: 1000 } })).toBe(90);
    expect(orderPartnerShare({ amount: 100 })).toBe(90);
  });
});
describe('guest details', () => {
  it.each([
    ['9876543210', '9876543210'],
    ['+91 98765 43210', '9876543210'],
    ['+919876543210', '9876543210'],
    ['919876543210', '9876543210'],
    ['09876543210', '9876543210'],
    ['98765-43210', '9876543210'],
    ['5876543210', null],
    ['987654321', null],
    ['+1 9876543210', null],
    ['abcdefghij', null],
  ])('phone %s → %s', (input, expected) => {
    expect(normaliseIndianPhone(input)).toBe(expected);
  });
  it('name is 2–80 characters', () => {
    expect(guestFormErrors({ name: 'A', phone: '9876543210' }).name).toBeTruthy();
    expect(guestFormErrors({ name: 'x'.repeat(81), phone: '9876543210' }).name).toBeTruthy();
    expect(guestFormErrors({ name: '  Asha   K ', phone: '9876543210' })).toEqual({});
    expect(guestSchema.parse({ name: '  Asha   K ', phone: '+91 98765 43210' })).toEqual({ name: 'Asha K', phone: '9876543210' });
  });
  it('email is optional but must be valid', () => {
    expect(guestFormErrors({ name: 'Asha', phone: '9876543210', email: '' })).toEqual({});
    expect(guestFormErrors({ name: 'Asha', phone: '9876543210', email: 'nope' }).email).toBeTruthy();
    expect(guestSchema.parse({ name: 'Asha', phone: '9876543210', email: 'A@B.in' }).email).toBe('a@b.in');
  });
});
