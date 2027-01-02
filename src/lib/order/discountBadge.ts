/**
 * The badge on the "Sign in and pay" card: whichever number is bigger for the customer.
 *
 * - The cap applied → "Save ₹30" (a percent would overstate the saving).
 * - The rupee saving is smaller than the percent number (₹6 < 10) → "10% off".
 * - Otherwise → "Save ₹x" (no ".00" for whole rupees).
 */
export function formatRupeesShort(paise: number): string {
  const rupees = Math.round(paise) / 100;
  const whole = Number.isInteger(rupees);
  return `₹${rupees.toLocaleString('en-IN', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 })}`;
}
export function discountBadge(discountPaise: number, percent: number, capped: boolean): string | null {
  if (!(discountPaise > 0)) return null;
  if (capped) return `Save ${formatRupeesShort(discountPaise)}`;
  if (discountPaise / 100 < percent) return `${percent}% off`;
  return `Save ${formatRupeesShort(discountPaise)}`;
}
