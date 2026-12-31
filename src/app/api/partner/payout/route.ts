import { NextRequest, NextResponse } from 'next/server';
import { resolvePartnerRequest } from '@/lib/authz';
import { withRequestLogger } from '@/lib/logger';
import { checkRateLimit, payoutRateLimit } from '@/lib/ratelimit';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';
import { payoutInputSchema, payoutIssue } from '@/lib/payouts/validation';
import { PayoutError, payoutView, refreshPayoutIfStale, setPartnerPayout } from '@/lib/payouts/service';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * GET /api/partner/payout (partner app bearer session or website session; shops waiting for
 * approval included) → { payout: null | { method, display, beneficiaryName, status, failureReason?, updatedAt } }
 * A pending payout last checked over 5 minutes ago is refreshed from Razorpay first.
 */
export async function GET(request: NextRequest) {
  const resolved = await resolvePartnerRequest(request, { allowInactive: true });
  if (resolved instanceof NextResponse) return resolved;
  const log = withRequestLogger(request, { partnerId: String(resolved.partner._id) });
  try {
    const payout = await refreshPayoutIfStale(resolved.partner.toObject ? resolved.partner.toObject() : resolved.partner).catch((error) => {
      log.warn({ err: error }, 'payout status refresh failed');
      return resolved.partner.payout;
    });
    return NextResponse.json({ payout: payoutView(payout) }, { headers: NO_STORE });
  } catch (error) {
    log.error({ err: error }, 'loading payout failed');
    return NextResponse.json({ success: false, error: 'Could not load payout details' }, { status: 500 });
  }
}

/**
 * POST /api/partner/payout
 *   { method: 'upi', vpa, beneficiaryName }
 *   { method: 'bank_account', accountNumber, confirmAccountNumber, ifsc, beneficiaryName }
 * Creates/updates the Razorpay Route linked account; stores only the masked display.
 * → { payout } (same shape as GET).
 * Errors: 400 invalid_payout { error, field? }, 422 payout_rejected, 503 payouts_unavailable, 429.
 * The body holds bank details: it is never logged.
 */
export async function POST(request: NextRequest) {
  const resolved = await resolvePartnerRequest(request, { allowInactive: true });
  if (resolved instanceof NextResponse) return resolved;
  // Where the money goes is the owner's decision (docs/PARTNER_TEAM.md)
  if (resolved.role !== 'owner') {
    return NextResponse.json({ success: false, code: 'owner_only', error: 'Only the shop owner can change the payout account.' }, { status: 403, headers: NO_STORE });
  }
  const partnerId = String(resolved.partner._id);
  const limited = await checkRateLimit(payoutRateLimit, `partner-payout:${partnerId}`);
  if (limited) return limited;
  const parsed = payoutInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const { field, error } = payoutIssue(parsed.error);
    return NextResponse.json({ success: false, code: 'invalid_payout', error, ...(field ? { field } : {}) }, { status: 400, headers: NO_STORE });
  }
  const log = withRequestLogger(request, { partnerId });
  try {
    await connectDB();
    const owner = await User.findById(resolved.partner.userId).select('email').lean<{ email: string } | null>().catch(() => null);
    if (!owner?.email) return NextResponse.json({ success: false, code: 'invalid_payout', error: 'Your account has no email address.' }, { status: 400, headers: NO_STORE });
    const payout = await setPartnerPayout(resolved.partner, parsed.data, { email: owner.email });
    return NextResponse.json({ payout }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof PayoutError) {
      return NextResponse.json(
        { success: false, code: error.code, error: error.message, ...(error.field ? { field: error.field } : {}) },
        { status: error.status, headers: NO_STORE }
      );
    }
    log.error({ err: error }, 'saving payout failed');
    return NextResponse.json({ success: false, code: 'payouts_unavailable', error: 'Payouts can’t be set up right now. Please try again later.' }, { status: 503, headers: NO_STORE });
  }
}
