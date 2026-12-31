import { z } from 'zod';

/** Body of POST /api/partner/register (docs/PAYOUTS.md). Dependency-free for tests. */

const text = (label: string, min: number, max: number) =>
  z.string({ message: `Enter the ${label}` }).trim().min(min, `Enter the ${label}`).max(max, `${label[0].toUpperCase()}${label.slice(1)} is too long`);

/** Indian mobile/landline: 10 digits, optional +91 / 91 / 0 prefix, spaces and dashes allowed. Normalised to +91XXXXXXXXXX. */
export const indianPhone = z
  .string({ message: 'Enter the shop’s phone number' })
  .trim()
  .transform((v) => v.replace(/[\s-]/g, ''))
  .refine((v) => /^(?:\+91|91|0)?[6-9]\d{9}$/.test(v), 'Enter a valid 10-digit Indian phone number')
  .transform((v) => `+91${v.slice(-10)}`);

export const registerPartnerSchema = z.object({
  shopName: text('shop name', 2, 80),
  ownerName: text('owner’s name', 2, 80),
  phone: indianPhone,
  address: z.object({
    line1: text('address', 2, 200),
    line2: z.string().trim().max(200).optional(),
    city: text('city', 2, 80),
    state: text('state', 2, 80),
    pincode: z.string({ message: 'Enter the PIN code' }).trim().regex(/^[1-9]\d{5}$/, 'Enter a valid 6-digit PIN code'),
  }),
  location: z
    .object({
      lat: z.number().finite().min(-90).max(90),
      lng: z.number().finite().min(-180).max(180),
    })
    .optional(),
});

export type RegisterPartnerInput = z.infer<typeof registerPartnerSchema>;

/** First problem as { field: 'address.city', error }. */
export function registerIssue(error: z.ZodError): { field?: string; error: string } {
  const issue = error.issues[0];
  if (!issue) return { error: 'Invalid shop details' };
  return { field: issue.path.length ? issue.path.join('.') : undefined, error: issue.message };
}
