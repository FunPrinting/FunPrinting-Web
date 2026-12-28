/**
 * Validation for the prices and services a shop owner sets (POST /api/partner/profile).
 *
 * Only known keys are accepted, every price must be a finite number of ₹0 or more (null is
 * not "free"), and every flag a boolean. Updates are partial: what is sent replaces those
 * fields, the rest keeps its saved value (old apps that don't send photo prices keep them).
 */
import { z } from 'zod';
import { resolveServicesOffered, type ServicesOffered } from '@/lib/catalog';

export const MAX_PRICE = 100_000;

const price = z
  .number({ error: 'must be a price of ₹0 or more' })
  .min(0, 'must be ₹0 or more')
  .max(MAX_PRICE, `must be at most ₹${MAX_PRICE.toLocaleString('en-IN')}`);

const sided = z.strictObject({ singleSided: price, doubleSided: price }).partial();
const paper = z.strictObject({ blackAndWhite: sided, color: sided }).partial();

export const partnerPricingSchema = z
  .strictObject({
    printing: z.strictObject({ a4: paper, a3: paper, letter: paper, legal: paper }).partial(),
    binding: z.union([price, z.strictObject({ spiral: price, perfect: price, staple: price }).partial()]),
    lamination: z.strictObject({ a4: price, a3: price }).partial(),
    scanning: price,
    photocopying: z.strictObject({ blackAndWhite: price, color: price }).partial(),
    plasticFiles: price,
    photo: z.strictObject({ passportSheet: price, idCardSheet: price, miniPrintSheet: price }).partial(),
    customServices: z.array(z.strictObject({ name: z.string().trim().min(1).max(60), price })).max(20),
  })
  .partial();

const flag = z.boolean({ error: 'must be true or false' });
const enabledOnly = z.strictObject({ enabled: flag }).partial();

export const servicesOfferedSchema = z
  .strictObject({
    printing: z
      .strictObject({
        enabled: flag,
        maxPaperSize: z.enum(['a4', 'a3', 'letter', 'legal']),
        supportsColor: flag,
        supportsBlackAndWhite: flag,
        supportsDoubleSided: flag,
      })
      .partial(),
    binding: z.strictObject({ enabled: flag, types: z.strictObject({ spiral: flag, perfect: flag, staple: flag }).partial() }).partial(),
    lamination: z.strictObject({ enabled: flag, maxSize: z.enum(['a4', 'a3']) }).partial(),
    scanning: enabledOnly,
    photocopying: z.strictObject({ enabled: flag, supportsColor: flag }).partial(),
    plasticFiles: enabledOnly,
    delivery: enabledOnly,
    photo: z.strictObject({ passport: flag, idCard: flag, miniPrints: flag }).partial(),
    customServices: z
      .array(z.strictObject({ name: z.string().trim().min(1).max(60), enabled: flag, priceUnit: z.enum(['per_page', 'per_item', 'per_order']) }))
      .max(20),
  })
  .partial();

export type PartnerPricingInput = z.infer<typeof partnerPricingSchema>;
export type ServicesOfferedInput = z.infer<typeof servicesOfferedSchema>;

/** "pricing.printing.a4.color.singleSided: must be ₹0 or more" */
export function firstIssue(prefix: string, error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return `Invalid ${prefix}`;
  const path = [prefix, ...issue.path.map(String)].join('.');
  if (issue.code === 'unrecognized_keys') return `${path}: unknown field ${issue.keys.map((k) => `"${k}"`).join(', ')}`;
  return `${path}: ${issue.message}`;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Dotted paths and values to write under `pricing`. Objects are walked down to their prices;
 * binding (stored as Mixed: a number on old shops) and customServices are written whole.
 */
export function pricingUpdates(input: PartnerPricingInput, current?: unknown): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = [];
  const walk = (value: unknown, path: string) => {
    if (isObj(value)) for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`);
    else if (value !== undefined) out.push([path, value]);
  };
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    if (key === 'binding') {
      const saved = isObj(current) && isObj(current.binding) ? current.binding : {};
      out.push(['binding', isObj(value) ? { ...saved, ...value } : value]);
    } else if (key === 'customServices') {
      out.push([key, value]);
    } else {
      walk(value, key);
    }
  }
  return out;
}

/** Saved servicesOffered (defaults filled in) with the sent sections merged on top. */
export function mergeServicesOffered(current: unknown, input: ServicesOfferedInput): ServicesOffered {
  const base = resolveServicesOffered(current);
  // Keep anything else the shop has stored (resolve only adds known sections)
  const out = { ...(isObj(current) ? current : {}), ...base } as ServicesOffered;
  for (const [key, value] of Object.entries(input) as Array<[keyof ServicesOffered, unknown]>) {
    if (value === undefined) continue;
    if (key === 'customServices') {
      out.customServices = value as ServicesOffered['customServices'];
    } else if (key === 'binding') {
      const v = value as NonNullable<ServicesOfferedInput['binding']>;
      out.binding = { ...base.binding, ...v, types: { ...base.binding.types, ...v.types } };
    } else {
      (out as unknown as Record<string, unknown>)[key] = { ...(base[key] as object), ...(value as object) };
    }
  }
  return out;
}
