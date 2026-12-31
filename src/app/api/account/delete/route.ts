import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser, hasCustomerBearer, requireUser, resolvePartnerRequest } from '@/lib/authz';
import { accountDeleteRateLimit, checkRateLimit } from '@/lib/ratelimit';
import { withRequestLogger } from '@/lib/logger';
import { deleteAccount, DeletionError } from '@/lib/accountDeletion';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/account/delete (docs/ACCOUNT_DELETION.md): deletes the signed-in user's account.
 *   Auth: website session, customer app bearer, or partner app bearer.
 *   Body: { confirm: 'DELETE' }
 *   200 { success: true }
 *   Errors { success: false, code, error }: 400 confirm_required, 401 unauthorized,
 *   409 orders_in_progress, 429 rate_limited.
 * A shop the user owns is deleted too; their email is removed from any shop team.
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

async function resolveUserId(request: NextRequest): Promise<string | NextResponse> {
  if (request.headers.get('authorization')) {
    if (hasCustomerBearer(request)) {
      const user = await requireUser(request);
      return user instanceof NextResponse ? user : user.id;
    }
    // Partner app (owner or team member); a deleted or inactive shop still may delete the account
    const resolved = await resolvePartnerRequest(request, { allowMissing: true, allowInactive: true });
    return resolved instanceof NextResponse ? resolved : resolved.userId;
  }
  const user = await getSessionUser();
  if (!user) return fail(401, 'unauthorized', 'Sign in first.');
  if (/^[0-9a-fA-F]{24}$/.test(user.id)) return user.id;
  const { default: connectDB } = await import('@/lib/mongodb');
  const { default: User } = await import('@/models/User');
  await connectDB();
  const doc = await User.findOne({ email: user.email }).select('_id').lean<{ _id: unknown } | null>();
  return doc ? String(doc._id) : fail(401, 'unauthorized', 'Sign in first.');
}

export async function POST(request: NextRequest) {
  const userId = await resolveUserId(request);
  if (userId instanceof NextResponse) return withCode(userId);
  const limited = await checkRateLimit(accountDeleteRateLimit, `account-delete:${userId}`);
  if (limited) return withCode(limited);
  const body = await request.json().catch(() => null);
  if (!body || body.confirm !== 'DELETE') return fail(400, 'confirm_required', 'Type DELETE to confirm.');
  const log = withRequestLogger(request, { userId });
  try {
    await deleteAccount(userId);
  } catch (error) {
    if (error instanceof DeletionError) return fail(error.status, error.code, error.message);
    log.error({ err: error }, 'account deletion failed');
    return fail(500, 'server_error', 'We couldn’t delete your account. Please try again.');
  }
  return NextResponse.json({ success: true }, { headers: NO_STORE });
}
