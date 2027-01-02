import 'server-only';
import crypto from 'crypto';
import connectDB from '@/lib/mongodb';
import Partner, { type IPartnerPayout } from '@/models/Partner';
import { logger } from '@/lib/logger';
import { createOrUpdateLinkedAccount, fetchLinkedAccount, type LinkedAccountDeps, type SettlementInput } from '@/lib/payments/linkedAccount';
import { payoutDisplay, type PayoutInput } from '@/lib/payouts/validation';

/**
 * Partner payouts through Razorpay Route linked accounts (docs/PAYOUTS.md). The partner
 * enters a UPI ID or bank account once; the server creates the linked account and stores
 * only the masked display. Partner.razorpayAccountId mirrors payout.linkedAccountId so
 * checkout, order assignment and pay links (Route transfers) keep using it.
 */

export const REFRESH_AFTER_MS = 5 * 60_000;

export interface PayoutView {
  method: 'upi' | 'bank_account';
  display: string;
  beneficiaryName: string;
  status: 'pending' | 'active' | 'failed';
  failureReason?: string;
  updatedAt: string;
}

export class PayoutError extends Error {
  constructor(message: string, public readonly status: number, public readonly code: 'invalid_payout' | 'payout_rejected' | 'payouts_unavailable', public readonly field?: string) {
    super(message);
    this.name = 'PayoutError';
  }
}

/** The response shape of GET/POST /api/partner/payout: masked data only. */
export function payoutView(payout: IPartnerPayout | null | undefined): PayoutView | null {
  if (!payout?.method) return null;
  return {
    method: payout.method,
    display: payout.display,
    beneficiaryName: payout.beneficiaryName,
    status: payout.status,
    ...(payout.failureReason ? { failureReason: payout.failureReason } : {}),
    updatedAt: new Date(payout.updatedAt).toISOString(),
  };
}

/**
 * True if Route can send this partner money: an active or pending payout account, or a
 * linked account an admin set by hand (older shops without a payout). A failed payout
 * counts as none.
 */
export function hasPayoutDestination(partner: { payout?: Pick<IPartnerPayout, 'status'> | null; razorpayAccountId?: string | null }): boolean {
  const s = partner.payout?.status;
  if (s) return s === 'active' || s === 'pending';
  return Boolean(partner.razorpayAccountId);
}

/** Going online / taking prepaid orders needs a payout account; shops with Cash on Pickup on are exempt. */
export function payoutRequiredFor(partner: { payout?: Pick<IPartnerPayout, 'status'> | null; razorpayAccountId?: string | null; cod?: { enabled?: boolean } | null }): boolean {
  return !hasPayoutDestination(partner) && !partner.cod?.enabled;
}

function settlementOf(input: PayoutInput): SettlementInput {
  return input.method === 'upi'
    ? { method: 'upi', vpa: input.vpa, beneficiaryName: input.beneficiaryName }
    : { method: 'bank_account', accountNumber: input.accountNumber, ifsc: input.ifsc, beneficiaryName: input.beneficiaryName };
}

/** Same details → same key (safe retries); new details → new key. The key is sent to Razorpay only. */
function idempotencyKey(partnerId: string, input: PayoutInput): string {
  const detail = input.method === 'upi' ? input.vpa : `${input.ifsc}:${input.accountNumber}`;
  return crypto.createHash('sha256').update(`payout:v1:${partnerId}:${input.method}:${detail}:${input.beneficiaryName.toLowerCase()}`).digest('hex').slice(0, 40);
}

interface PartnerForPayout {
  _id: unknown;
  businessName: string;
  phoneNumbers?: string[];
  payout?: IPartnerPayout | null;
  razorpayAccountId?: string | null;
}

/** Creates/updates the linked account and saves the masked payout. Throws PayoutError. */
export async function setPartnerPayout(
  partner: PartnerForPayout,
  input: PayoutInput,
  owner: { email: string },
  deps: LinkedAccountDeps = {}
): Promise<PayoutView> {
  const partnerId = String(partner._id);
  const phone = partner.phoneNumbers?.find((p) => p && p.replace(/\D/g, '').length >= 10);
  if (!phone) throw new PayoutError('Add your shop’s phone number first.', 400, 'invalid_payout', 'phone');
  const existingAccountId = partner.payout?.linkedAccountId || undefined;
  const result = await createOrUpdateLinkedAccount(
    { partnerId, businessName: partner.businessName, email: owner.email, phone, settlement: settlementOf(input), idempotencyKey: idempotencyKey(partnerId, input), existingAccountId },
    deps
  );
  const log = logger.child({ partnerId, method: input.method });
  if (result.kind === 'disabled') {
    log.error({ reason: result.message }, 'payout setup unavailable (Route not enabled or keys missing)');
    throw new PayoutError('Payouts can’t be set up right now. Please try again later.', 503, 'payouts_unavailable');
  }
  if (result.kind === 'rejected') {
    log.warn({ reason: result.message }, 'payout details rejected by Razorpay');
    throw new PayoutError(result.message || 'Razorpay could not verify these details. Check them and try again.', 422, 'payout_rejected');
  }
  if (result.kind === 'error' || result.kind === 'conflict') {
    log.error({ kind: result.kind, reason: result.message }, 'payout setup failed');
    throw new PayoutError('Payouts can’t be set up right now. Please try again later.', 503, 'payouts_unavailable');
  }
  const now = new Date();
  const payout: IPartnerPayout = {
    method: input.method,
    display: payoutDisplay(input),
    beneficiaryName: input.beneficiaryName,
    status: result.status,
    ...(result.failureReason ? { failureReason: result.failureReason } : {}),
    linkedAccountId: result.accountId,
    ...(result.settlementAccountId ? { settlementAccountId: result.settlementAccountId } : {}),
    updatedAt: now,
    lastCheckedAt: now,
  };
  await connectDB();
  await Partner.updateOne({ _id: partnerId }, { $set: { payout, razorpayAccountId: result.accountId } });
  log.info({ status: payout.status, linkedAccountId: result.accountId }, 'partner payout account saved');
  return payoutView(payout)!;
}

/** Lazy status refresh: a pending payout last checked over 5 minutes ago is re-read from Razorpay. */
export async function refreshPayoutIfStale(partner: PartnerForPayout, deps: LinkedAccountDeps = {}, now = Date.now()): Promise<IPartnerPayout | null> {
  const payout = partner.payout;
  if (!payout?.method) return null;
  if (payout.status !== 'pending' || !payout.linkedAccountId) return payout;
  const last = payout.lastCheckedAt ? new Date(payout.lastCheckedAt).getTime() : 0;
  if (now - last < REFRESH_AFTER_MS) return payout;
  const result = await fetchLinkedAccount(payout.linkedAccountId, deps);
  const checkedAt = new Date(now);
  const next: IPartnerPayout = { ...payout, lastCheckedAt: checkedAt };
  if (result.kind === 'ok' && result.status !== payout.status) {
    next.status = result.status;
    next.updatedAt = checkedAt;
    if (result.failureReason) next.failureReason = result.failureReason;
    else delete next.failureReason;
  }
  await connectDB();
  await Partner.updateOne({ _id: String(partner._id), 'payout.linkedAccountId': payout.linkedAccountId }, { $set: { payout: next } });
  return next;
}
