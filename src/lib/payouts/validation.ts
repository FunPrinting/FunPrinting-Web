import { z } from 'zod';

/**
 * Payout details a partner enters (POST /api/partner/payout, docs/PAYOUTS.md) and the
 * masked form we keep. Dependency-free so it is shared by routes and tests.
 */

export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const VPA_RE = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9.\-]{1,63}$/;

const beneficiaryName = z
  .string({ message: 'Enter the account holder’s name' })
  .trim()
  .min(3, 'Enter the account holder’s full name')
  .max(120, 'Name is too long')
  .regex(/^[A-Za-z][A-Za-z .'-]*$/, 'Use letters only in the account holder’s name');

export const payoutInputSchema = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('upi'),
    vpa: z.string({ message: 'Enter your UPI ID' }).trim().toLowerCase().regex(VPA_RE, 'Enter a valid UPI ID, like name@okaxis'),
    beneficiaryName,
  }),
  z
    .object({
      method: z.literal('bank_account'),
      accountNumber: z.string({ message: 'Enter the account number' }).trim().regex(/^\d{9,18}$/, 'Account number must be 9 to 18 digits'),
      confirmAccountNumber: z.string({ message: 'Enter the account number again' }).trim(),
      ifsc: z.string({ message: 'Enter the IFSC' }).trim().toUpperCase().regex(IFSC_RE, 'Enter a valid IFSC, like HDFC0001234'),
      beneficiaryName,
    })
    .refine((b) => b.accountNumber === b.confirmAccountNumber, { message: 'Account numbers do not match', path: ['confirmAccountNumber'] }),
]);

export type PayoutInput = z.infer<typeof payoutInputSchema>;

/** First problem as { field, error } (field: the input name the forms use). */
export function payoutIssue(error: z.ZodError): { field?: string; error: string } {
  const issue = error.issues[0];
  if (!issue) return { error: 'Invalid payout details' };
  const field = issue.path.length ? String(issue.path[0]) : undefined;
  // Missing/unknown method → the discriminator message is not friendly
  if (field === 'method' || (!field && issue.code === 'invalid_union')) return { field: 'method', error: 'Choose UPI or bank account' };
  return { field, error: issue.message };
}

/** ab••••@okaxis: first 2 characters of the handle and the full @psp. */
export function maskVpa(vpa: string): string {
  const [handle, psp = ''] = vpa.trim().toLowerCase().split('@');
  return `${handle.slice(0, 2)}••••@${psp}`;
}

/** HDFC0001234 •••• 6789: IFSC and the last 4 digits. */
export function maskBankAccount(ifsc: string, accountNumber: string): string {
  return `${ifsc.toUpperCase()} •••• ${accountNumber.replace(/\D/g, '').slice(-4)}`;
}

export function payoutDisplay(input: PayoutInput): string {
  return input.method === 'upi' ? maskVpa(input.vpa) : maskBankAccount(input.ifsc, input.accountNumber);
}
