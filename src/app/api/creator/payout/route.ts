import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/authz';
import { withRequestLogger } from '@/lib/logger';
import { checkRateLimit, creatorPayoutRateLimit } from '@/lib/ratelimit';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';
import type { IPayoutAccount } from '@/models/payoutAccount';
import { payoutInputSchema, payoutIssue } from '@/lib/payouts/validation';
import { PayoutError, payoutView, refreshOwnerPayoutIfStale, setCreatorPayout } from '@/lib/payouts/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };

type CreatorDoc = { _id: unknown; name?: string; email: string; phone?: string; creatorPayout?: IPayoutAccount | null };

async function loadCreator(email: string) {
  await connectDB();
  return User.findOne({ email: email.toLowerCase() }).select('name email phone creatorPayout').lean<CreatorDoc | null>();
}

/** 10-digit Indian mobile, optionally with +91 / 0 and spaces. Returns the 10 digits or null. */
function indianMobile(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/\D/g, '');
  const ten = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits.length === 11 && digits.startsWith('0') ? digits.slice(1) : digits;
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

/**
 * GET /api/creator/payout (signed-in user: web session or customer app token)
 *   → { payout: null | { method, display, beneficiaryName, status, failureReason?, updatedAt }, hasPhone }
 * Same shape as GET /api/partner/payout. A pending payout last checked over 5 minutes ago
 * is refreshed from Razorpay first.
 */
export async function GET(request: NextRequest) {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  const log = withRequestLogger(request, { userId: user.id });
  try {
    const creator = await loadCreator(user.email);
    if (!creator) return NextResponse.json({ payout: null, hasPhone: false }, { headers: NO_STORE });
    const payout = await refreshOwnerPayoutIfStale({ type: 'creator', id: String(creator._id) }, creator.creatorPayout).catch((error) => {
      log.warn({ err: error }, 'creator payout status refresh failed');
      return creator.creatorPayout ?? null;
    });
    return NextResponse.json({ payout: payoutView(payout), hasPhone: Boolean(indianMobile(creator.phone ?? '')) }, { headers: NO_STORE });
  } catch (error) {
    log.error({ err: error }, 'loading creator payout failed');
    return NextResponse.json({ success: false, error: 'Could not load payout details' }, { status: 500 });
  }
}

/**
 * POST /api/creator/payout
 *   { method: 'upi', vpa, beneficiaryName, phone? }
 *   { method: 'bank_account', accountNumber, confirmAccountNumber, ifsc, beneficiaryName, phone? }
 * Same body, response and errors as POST /api/partner/payout; `phone` (10-digit mobile) is
 * only needed when the account has none (Razorpay requires one) and is saved to it.
 * Errors: 400 invalid_payout { error, field? }, 422 payout_rejected, 503 payouts_unavailable, 429.
 * The body holds bank details: it is never logged.
 */
export async function POST(request: NextRequest) {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  const limited = await checkRateLimit(creatorPayoutRateLimit, `creator-payout:${user.email.toLowerCase()}`);
  if (limited) return limited;
  const body = await request.json().catch(() => null);
  const parsed = payoutInputSchema.safeParse(body);
  if (!parsed.success) {
    const { field, error } = payoutIssue(parsed.error);
    return NextResponse.json({ success: false, code: 'invalid_payout', error, ...(field ? { field } : {}) }, { status: 400, headers: NO_STORE });
  }
  const log = withRequestLogger(request, { userId: user.id });
  try {
    const creator = await loadCreator(user.email);
    if (!creator?.email) return NextResponse.json({ success: false, code: 'invalid_payout', error: 'Your account has no email address.' }, { status: 400, headers: NO_STORE });
    let phone = indianMobile(creator.phone ?? '');
    const givenPhone = body && typeof body === 'object' ? (body as { phone?: unknown }).phone : undefined;
    if (!phone && givenPhone !== undefined && givenPhone !== '') {
      phone = indianMobile(givenPhone);
      if (!phone) return NextResponse.json({ success: false, code: 'invalid_payout', error: 'Enter a 10-digit mobile number', field: 'phone' }, { status: 400, headers: NO_STORE });
    }
    const payout = await setCreatorPayout({ ...creator, phone }, parsed.data);
    if (phone && phone !== creator.phone) await User.updateOne({ _id: creator._id, $or: [{ phone: { $exists: false } }, { phone: '' }, { phone: null }, { phone: creator.phone }] }, { $set: { phone } });
    return NextResponse.json({ payout }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof PayoutError) {
      return NextResponse.json(
        { success: false, code: error.code, error: error.message, ...(error.field ? { field: error.field } : {}) },
        { status: error.status, headers: NO_STORE }
      );
    }
    log.error({ err: error }, 'saving creator payout failed');
    return NextResponse.json({ success: false, code: 'payouts_unavailable', error: 'Payouts can’t be set up right now. Please try again later.' }, { status: 503, headers: NO_STORE });
  }
}
