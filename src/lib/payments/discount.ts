/**
 * First-order sign-in discount: pure money rules (no database).
 *
 * The offer is the platform's cut of the printing (100 − PARTNER_SHARE_PERCENT), so the
 * shop is paid exactly as before and the platform gives up (part of) its share:
 *
 * - discount = percent × printing subtotal (delivery excluded), rounded to whole paise,
 *   capped at ₹30;
 * - the processing fee is charged on the discounted subtotal;
 * - the partner share stays computed on the full printing amount;
 * - the discount is clamped so the platform share never goes below 0.
 */
import { PARTNER_SHARE_PERCENT, partnerShareOf, percentOf, withProcessingFee, type Totals } from '@/lib/payments/money';
export const FIRST_ORDER_DISCOUNT_CAP_PAISE = 3000;
export type DiscountKind = 'first_order';
export interface OrderDiscount {
  kind: DiscountKind;
  amountPaise: number;
  percent: number;
}
/** The offer percent: what the platform keeps of the printing. */
export function firstOrderDiscountPercent(partnerSharePercent = PARTNER_SHARE_PERCENT): number {
  return Math.max(0, 100 - partnerSharePercent);
}
export interface DiscountInput {
  /** Order subtotal in paise (printing + delivery), before the discount and the fee. */
  subtotal: number;
  /** Delivery part of the subtotal (paise). */
  delivery?: number;
  deliveryByShop?: boolean;
  /** Template creator share (paise), if any. */
  creatorShare?: number;
  percent?: number;
  capPaise?: number;
}
export interface DiscountResult {
  amountPaise: number;
  percent: number;
  /** True when the ₹30 cap (or the platform share clamp) lowered the discount. */
  capped: boolean;
}
export function firstOrderDiscount(input: DiscountInput): DiscountResult {
  const percent = input.percent ?? firstOrderDiscountPercent();
  const cap = input.capPaise ?? FIRST_ORDER_DISCOUNT_CAP_PAISE;
  const delivery = Math.max(0, Math.round(input.delivery ?? 0));
  const subtotal = Math.max(0, Math.round(input.subtotal));
  const printing = Math.max(0, subtotal - delivery);
  const raw = percentOf(printing, percent);
  let amount = Math.min(raw, cap);
  // The partner share is unchanged by the discount; the platform share absorbs it
  const partnerShare = partnerShareOf({ subtotal, delivery, deliveryByShop: Boolean(input.deliveryByShop) });
  const maxDiscount = Math.max(0, subtotal - partnerShare - (input.creatorShare ?? 0));
  amount = Math.max(0, Math.min(amount, maxDiscount));
  return { amountPaise: amount, percent, capped: amount < raw };
}
export interface DiscountedTotals extends Totals {
  discount: number;
  /** Subtotal before the discount (the partner share is computed on this). */
  fullSubtotal: number;
}
/** Totals with the discount taken off the subtotal and the fee on the discounted subtotal. */
export function discountedTotals(subtotalPaise: number, discountPaise: number): DiscountedTotals {
  const fullSubtotal = Math.round(subtotalPaise);
  const discount = Math.max(0, Math.min(Math.round(discountPaise), fullSubtotal));
  return { ...withProcessingFee(fullSubtotal - discount), discount, fullSubtotal };
}
/** Shares of a (possibly discounted) payment; throws if the platform share would go negative. */
export function sharesWithDiscount(input: { subtotal: number; discount: number; delivery: number; deliveryByShop: boolean; creatorShare?: number; routed: boolean }): {
  partnerShare?: number;
  platformShare: number;
} {
  const full = input.subtotal + input.discount;
  const partnerShare = input.routed ? partnerShareOf({ subtotal: full, delivery: input.delivery, deliveryByShop: input.deliveryByShop }) : undefined;
  const platformShare = input.subtotal - (partnerShare ?? 0) - (input.creatorShare ?? 0);
  if (platformShare < 0) throw new RangeError(`Platform share would be negative (${platformShare} paise)`);
  return { partnerShare, platformShare };
}
