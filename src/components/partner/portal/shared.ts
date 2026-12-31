/** Shared bits of the partner portal pages (src/app/partner/(portal)). */

export type Partner = any;
export type PartnerOrder = any;
export type PartnerRole = 'owner' | 'member';

export const TONE = { neutral: 'bg-muted text-muted-foreground', primary: 'bg-accent text-accent-foreground', success: 'bg-success/10 text-success', warning: 'bg-warning/10 text-warning', danger: 'bg-destructive/10 text-destructive' };

/** Failed, flagged, or taken by a device that stopped reporting. */
export const isProblem = (job?: PartnerOrder['job']) =>
  Boolean(job) &&
  job.status !== 'cancelled' &&
  (job.status === 'failed' || Boolean(job.needsAttention) || (['claimed', 'printing'].includes(job.status) && job.leaseUntil && new Date(job.leaseUntil).getTime() < Date.now()));

export const rupees = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** Error from POST /api/partner/profile, with the server's code and field when it sent them. */
export class ProfileSaveError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly field?: string) {
    super(message);
  }
}

export async function saveProfile(patch: Record<string, unknown>) {
  const res = await fetch('/api/partner/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) throw new ProfileSaveError(data.error || 'Could not save', res.status, data.code, data.field);
  return data.partner as Partner;
}

/** Customers pay online, so a shop without a payout account (and without Cash on Pickup) can't go online. Mirrors payoutRequiredFor (src/lib/payouts/service.ts). */
export function payoutMissing(partner: Partner): boolean {
  const s = partner?.payout?.status;
  const hasDestination = s ? s === 'active' || s === 'pending' : Boolean(partner?.razorpayAccountId);
  return !hasDestination && !partner?.cod?.enabled;
}
