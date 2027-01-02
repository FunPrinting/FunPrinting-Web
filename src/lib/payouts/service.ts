import 'server-only';
import crypto from 'crypto';
import connectDB from '@/lib/mongodb';
import Partner, { type IPartnerPayout } from '@/models/Partner';
import User from '@/models/User';
import type { IPayoutAccount } from '@/models/payoutAccount';
import { logger } from '@/lib/logger';
import { createOrUpdateLinkedAccount, fetchLinkedAccount, type LinkedAccountDeps, type SettlementInput } from '@/lib/payments/linkedAccount';
import { payoutDisplay, type PayoutInput } from '@/lib/payouts/validation';

/**
 * Payouts through Razorpay Route linked accounts (docs/PAYOUTS.md), for two owner types:
 * - 'partner' (a shop): Partner.payout. Partner.razorpayAccountId mirrors
 *   payout.linkedAccountId so checkout, order assignment and pay links keep using it.
 * - 'creator' (a template creator): User.creatorPayout; template sales send the creator
 *   share to it as a Route transfer (src/lib/payments/links.ts).
 * The owner enters a UPI ID or bank account once; the server creates the linked account
 * and stores only the masked display.
 */
export type PayoutOwnerType = 'partner' | 'creator';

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
export function payoutView(payout: IPayoutAccount | null | undefined): PayoutView | null {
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
function idempotencyKey(ownerKey: string, input: PayoutInput): string {
  const detail = input.method === 'upi' ? input.vpa : `${input.ifsc}:${input.accountNumber}`;
  return crypto.createHash('sha256').update(`payout:v1:${ownerKey}:${input.method}:${detail}:${input.beneficiaryName.toLowerCase()}`).digest('hex').slice(0, 40);
}

interface PartnerForPayout {
  _id: unknown;
  businessName: string;
  phoneNumbers?: string[];
  payout?: IPartnerPayout | null;
  razorpayAccountId?: string | null;
}

/** Who the payout belongs to, as the generic functions need it. */
export interface PayoutOwner {
  type: PayoutOwnerType;
  /** Partner._id or User._id */
  id: string;
  /** Shop name, or the creator's name (Razorpay legal name of the linked account). */
  name: string;
  email: string;
  phone?: string | null;
  payout?: IPayoutAccount | null;
}

/** Razorpay reference_id: the shop id for partners (unchanged), creator_<userId> for creators. */
function referenceFor(owner: Pick<PayoutOwner, 'type' | 'id'>) {
  return owner.type === 'partner' ? owner.id : `creator_${owner.id}`;
}

async function savePayout(owner: Pick<PayoutOwner, 'type' | 'id'>, payout: IPayoutAccount) {
  await connectDB();
  if (owner.type === 'partner') {
    await Partner.updateOne({ _id: owner.id }, { $set: { payout, razorpayAccountId: payout.linkedAccountId } });
  } else {
    await User.updateOne({ _id: owner.id }, { $set: { creatorPayout: payout } });
  }
}

/** A creator must not take over a shop's linked account (same email at Razorpay). */
async function notAShopAccount(accountId: string): Promise<boolean> {
  await connectDB();
  return !(await Partner.exists({ $or: [{ razorpayAccountId: accountId }, { 'payout.linkedAccountId': accountId }] }));
}

/** Creates/updates the linked account and saves the masked payout. Throws PayoutError. */
export async function setPayout(owner: PayoutOwner, input: PayoutInput, deps: LinkedAccountDeps = {}): Promise<PayoutView> {
  const phone = owner.phone && owner.phone.replace(/\D/g, '').length >= 10 ? owner.phone : undefined;
  if (!phone) {
    throw new PayoutError(owner.type === 'partner' ? 'Add your shop’s phone number first.' : 'Add your phone number first.', 400, 'invalid_payout', 'phone');
  }
  const ownerKey = owner.type === 'partner' ? owner.id : `creator:${owner.id}`;
  const result = await createOrUpdateLinkedAccount(
    {
      partnerId: owner.id,
      referenceId: referenceFor(owner),
      businessName: owner.name,
      email: owner.email,
      phone,
      settlement: settlementOf(input),
      idempotencyKey: idempotencyKey(ownerKey, input),
      existingAccountId: owner.payout?.linkedAccountId || undefined,
      ...(owner.type === 'creator' ? { reuseConflictingAccount: notAShopAccount } : {}),
    },
    deps
  );
  const log = logger.child(owner.type === 'partner' ? { partnerId: owner.id, method: input.method } : { creatorUserId: owner.id, method: input.method });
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
  const payout: IPayoutAccount = {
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
  await savePayout(owner, payout);
  log.info({ status: payout.status, linkedAccountId: result.accountId }, `${owner.type} payout account saved`);
  return payoutView(payout)!;
}

/** Shop payout (POST /api/partner/payout). Throws PayoutError. */
export async function setPartnerPayout(
  partner: PartnerForPayout,
  input: PayoutInput,
  owner: { email: string },
  deps: LinkedAccountDeps = {}
): Promise<PayoutView> {
  const phone = partner.phoneNumbers?.find((p) => p && p.replace(/\D/g, '').length >= 10);
  return setPayout({ type: 'partner', id: String(partner._id), name: partner.businessName, email: owner.email, phone, payout: partner.payout }, input, deps);
}

/** Creator payout (POST /api/creator/payout). Throws PayoutError. */
export async function setCreatorPayout(
  user: { _id: unknown; name?: string | null; email: string; phone?: string | null; creatorPayout?: IPayoutAccount | null },
  input: PayoutInput,
  deps: LinkedAccountDeps = {}
): Promise<PayoutView> {
  return setPayout({ type: 'creator', id: String(user._id), name: user.name || user.email.split('@')[0], email: user.email, phone: user.phone, payout: user.creatorPayout }, input, deps);
}

/** Route destination of a creator: the linked account of an active or pending creator payout. */
export function creatorRouteAccount(user: { creatorPayout?: Pick<IPayoutAccount, 'status' | 'linkedAccountId'> | null } | null | undefined): string | undefined {
  const p = user?.creatorPayout;
  if (!p?.linkedAccountId) return undefined;
  return p.status === 'active' || p.status === 'pending' ? p.linkedAccountId : undefined;
}

/** Lazy status refresh: a pending payout last checked over 5 minutes ago is re-read from Razorpay. */
export async function refreshOwnerPayoutIfStale(
  owner: Pick<PayoutOwner, 'type' | 'id'>,
  payout: IPayoutAccount | null | undefined,
  deps: LinkedAccountDeps = {},
  now = Date.now()
): Promise<IPayoutAccount | null> {
  if (!payout?.method) return null;
  if (payout.status !== 'pending' || !payout.linkedAccountId) return payout;
  const last = payout.lastCheckedAt ? new Date(payout.lastCheckedAt).getTime() : 0;
  if (now - last < REFRESH_AFTER_MS) return payout;
  const result = await fetchLinkedAccount(payout.linkedAccountId, deps);
  const checkedAt = new Date(now);
  const next: IPayoutAccount = { ...payout, lastCheckedAt: checkedAt };
  if (result.kind === 'ok' && result.status !== payout.status) {
    next.status = result.status;
    next.updatedAt = checkedAt;
    if (result.failureReason) next.failureReason = result.failureReason;
    else delete next.failureReason;
  }
  await connectDB();
  if (owner.type === 'partner') {
    await Partner.updateOne({ _id: owner.id, 'payout.linkedAccountId': payout.linkedAccountId }, { $set: { payout: next } });
  } else {
    await User.updateOne({ _id: owner.id, 'creatorPayout.linkedAccountId': payout.linkedAccountId }, { $set: { creatorPayout: next } });
  }
  return next;
}

export function refreshPayoutIfStale(partner: PartnerForPayout, deps: LinkedAccountDeps = {}, now = Date.now()): Promise<IPartnerPayout | null> {
  return refreshOwnerPayoutIfStale({ type: 'partner', id: String(partner._id) }, partner.payout, deps, now);
}
