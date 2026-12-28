import { z } from 'zod';

/** Request bodies of the partner shop API (/api/partner/shops). */

const b = z.boolean().optional();

/** Shop.services: any part of servicesOffered; unknown fields are refused. */
export const shopServicesSchema = z
  .object({
    printing: z.strictObject({ enabled: b, maxPaperSize: z.enum(['a4', 'a3', 'letter', 'legal']).optional(), supportsColor: b, supportsBlackAndWhite: b, supportsDoubleSided: b }).optional(),
    binding: z.strictObject({ enabled: b, types: z.strictObject({ spiral: b, perfect: b, staple: b }).optional() }).optional(),
    lamination: z.strictObject({ enabled: b, maxSize: z.enum(['a4', 'a3']).optional() }).optional(),
    scanning: z.strictObject({ enabled: b }).optional(),
    photocopying: z.strictObject({ enabled: b, supportsColor: b }).optional(),
    plasticFiles: z.strictObject({ enabled: b }).optional(),
    delivery: z.strictObject({ enabled: b }).optional(),
    photo: z.strictObject({ passport: b, idCard: b, miniPrints: b }).optional(),
    customServices: z.array(z.strictObject({ name: z.string().trim().min(1).max(100), enabled: z.boolean() })).max(50).optional(),
  })
  .strict();

const text = (max: number) => z.string().trim().max(max);

export const shopAddressSchema = z.strictObject({
  street: text(200).optional(),
  city: text(100).optional(),
  state: text(100).optional(),
  zipCode: z.string().trim().regex(/^\d{6}$/, 'PIN code must be 6 digits').or(z.literal('')).optional(),
});

export const shopLocationSchema = z.strictObject({
  type: z.literal('Point').default('Point'),
  coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]),
});

const fields = {
  name: text(120).min(1, 'Shop name is required'),
  address: shopAddressSchema.optional(),
  location: shopLocationSchema.nullable().optional(),
  phone: z.string().trim().regex(/^\+?[\d\s-]{6,20}$/, 'Enter a valid phone number').or(z.literal('')).nullable().optional(),
  openHours: text(300).nullable().optional(),
  services: shopServicesSchema.optional(),
};

export const createShopSchema = z.strictObject(fields);
export const updateShopSchema = z.strictObject({ ...fields, name: fields.name.optional(), isActive: z.boolean().optional() });

export type CreateShopInput = z.infer<typeof createShopSchema>;
export type UpdateShopInput = z.infer<typeof updateShopSchema>;

/** The first problem of a failed parse, as "field: message". */
export function firstIssue(error: z.ZodError): string {
  const i = error.issues[0];
  return i ? `${i.path.join('.') || 'body'}: ${i.message}` : 'Invalid request';
}
