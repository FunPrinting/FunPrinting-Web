/**
 * Guest checkout details (no account, no OTP): shared by the order page and the server.
 */
import { z } from 'zod';
/** 10-digit Indian mobile starting 6–9; accepts +91 / 91 / 0 prefixes, spaces and dashes. */
export function normaliseIndianPhone(input: string): string | null {
  let digits = String(input ?? '').replace(/[\s\-().]/g, '');
  if (digits.startsWith('+91')) digits = digits.slice(3);
  else if (digits.startsWith('+')) return null;
  else if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}
export const guestNameSchema = z
  .string()
  .transform((s) => s.trim().replace(/\s+/g, ' '))
  .pipe(z.string().min(2, 'Enter your name (at least 2 letters)').max(80, 'Name is too long (80 characters at most)'));
export const guestPhoneSchema = z
  .string()
  .max(20, 'Enter a 10-digit mobile number')
  .transform((s, ctx) => {
    const phone = normaliseIndianPhone(s);
    if (!phone) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a 10-digit Indian mobile number' });
      return z.NEVER;
    }
    return phone;
  });
export const guestSchema = z.object({
  name: guestNameSchema,
  phone: guestPhoneSchema,
  email: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((s) => (s ? s.toLowerCase() : undefined))
    .pipe(z.string().email('Enter a valid email or leave it empty').optional()),
});
export type GuestDetails = z.infer<typeof guestSchema>;
/** Field errors for the guest form ({} when valid). */
export function guestFormErrors(input: { name: string; phone: string; email?: string }): Partial<Record<'name' | 'phone' | 'email', string>> {
  const parsed = guestSchema.safeParse({ ...input, email: input.email?.trim() ? input.email : undefined });
  if (parsed.success) return {};
  const out: Partial<Record<'name' | 'phone' | 'email', string>> = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path[0] as 'name' | 'phone' | 'email';
    if (key && !out[key]) out[key] = issue.message;
  }
  return out;
}
