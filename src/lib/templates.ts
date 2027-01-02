/**
 * Legacy DynamicTemplate.category values. Categories are no longer shown or asked for;
 * the APIs still accept one of these from older clients (the mobile app).
 */
export const TEMPLATE_CATEGORIES = [
  { value: 'lab-manual', label: 'Lab manual' },
  { value: 'assignment', label: 'Assignment' },
  { value: 'report', label: 'Report' },
  { value: 'certificate', label: 'Certificate' },
  { value: 'other', label: 'Other' },
] as const;

export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number]['value'];


/** "Free" or "₹49". */
export const priceLabel = (t: { isPaid?: boolean; price?: number }) => (t.isPaid && (t.price ?? 0) > 0 ? `₹${t.price}` : 'Free');
