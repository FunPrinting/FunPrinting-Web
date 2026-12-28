import { getProduct } from '@/lib/catalog';
import type { PrintOptions } from '@/lib/order/files';

/**
 * File options for a product picked on a shop page (/order?shop=<code>&product=<id>).
 * Print products only set the paper size (the product follows the size, so the customer
 * can still change it); photo products set the product and its default photos per sheet.
 * Null for an unknown product.
 */
export function presetForProduct(productId: string | null | undefined): Partial<PrintOptions> | null {
  const def = productId ? getProduct(productId) : undefined;
  if (!def) return null;
  switch (def.id) {
    case 'print_a4':
    case 'print_a3':
    case 'print_legal':
      return { pageSize: def.paperSize ?? 'A4' };
    case 'binding_spiral':
    case 'binding_perfect':
    case 'binding_staple':
      return { finishing: 'binding', bindingType: def.id.replace('binding_', '') as PrintOptions['bindingType'] };
    case 'lamination':
      return { lamination: true };
    case 'plastic_file':
      return { finishing: 'file', plasticFile: true };
    case 'passport_photo':
    case 'id_card_copy':
    case 'mini_prints': {
      const perSheet = def.options.find((o) => o.key === 'perSheet');
      return { product: def.id, ...(perSheet && typeof perSheet.default === 'number' ? { perSheet: perSheet.default } : {}) };
    }
  }
}
