import { NextRequest, NextResponse } from 'next/server';
import { resolvePartnerRequest } from '@/lib/authz';
import { accountDeleteRateLimit, checkRateLimit } from '@/lib/ratelimit';
import { withRequestLogger } from '@/lib/logger';
import { deleteShopByOwner, DeletionError } from '@/lib/accountDeletion';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/partner/delete (docs/ACCOUNT_DELETION.md): the owner deletes the shop. The user
 * account stays as a normal customer account. Every partner app session of the shop is
 * signed out, so the app must sign out too.
 *   Body: { confirm: '<current shop name>' } (trimmed, case-insensitive)
 *   200 { success: true }
 *   Errors { success: false, code, error }: 400 confirm_mismatch, 401, 403 owner_only
 *   (members leave with DELETE /api/partner/team), 409 orders_in_progress, 429 rate_limited.
 */
const NO_STORE = { 'Cache-Control': 'no-store' };
const fail = (status: number, code: string, error: string) => NextResponse.json({ success: false, code, error }, { status, headers: NO_STORE });

/** Gives auth and rate-limit answers the { success:false, code, error } shape of this endpoint. */
async function withCode(res: NextResponse): Promise<NextResponse> {
  const body = await res.clone().json().catch(() => ({}));
  if (body.code) return res;
  const code = res.status === 401 ? 'unauthorized' : res.status === 429 ? 'rate_limited' : res.status === 403 ? 'forbidden' : res.status === 404 ? 'not_found' : res.status === 426 ? 'upgrade_required' : 'error';
  const headers = new Headers(res.headers);
  headers.set('Cache-Control', 'no-store');
  return NextResponse.json({ ...body, success: false, code, error: body.error || 'Request failed' }, { status: res.status, headers });
}

export async function POST(request: NextRequest) {
  const resolved = await resolvePartnerRequest(request, { allowInactive: true });
  if (resolved instanceof NextResponse) return withCode(resolved);
  const partnerId = String(resolved.partner._id);
  const limited = await checkRateLimit(accountDeleteRateLimit, `partner-delete:${resolved.userId}`);
  if (limited) return withCode(limited);
  const body = await request.json().catch(() => null);
  try {
    await deleteShopByOwner(resolved.partner, resolved.role, body?.confirm);
  } catch (error) {
    if (error instanceof DeletionError) return fail(error.status, error.code, error.message);
    withRequestLogger(request, { partnerId }).error({ err: error }, 'shop deletion failed');
    return fail(500, 'server_error', 'We couldn’t delete the shop. Please try again.');
  }
  return NextResponse.json({ success: true }, { headers: NO_STORE });
}
