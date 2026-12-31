import { NextRequest, NextResponse } from 'next/server';
import { withRequestLogger } from '@/lib/logger';
import { appSignInRateLimit, checkRateLimit, getClientIdentifier } from '@/lib/ratelimit';
import { appSignInErrorResponse, NO_STORE, signInError } from '@/lib/appSignIn/http';
import { declineInvite, TeamError } from '@/lib/partnerTeam';
import { inviteRef, resolveInviteCaller } from '@/lib/partnerInvites/caller';

export const dynamic = 'force-dynamic';

/** POST /api/partner/invites/decline { id } | { token } → { success: true }. Same auth and errors as accept. */
export async function POST(request: NextRequest) {
  const limited = await checkRateLimit(appSignInRateLimit, `invite-decline:${getClientIdentifier(request)}`);
  if (limited) return limited;
  const ref = inviteRef(await request.json().catch(() => null));
  if (!ref) return signInError(400, 'invalid_request', 'Missing invitation.');
  try {
    const caller = await resolveInviteCaller(request);
    if (caller instanceof NextResponse) return caller;
    await declineInvite(ref, { email: caller.email });
    return NextResponse.json({ success: true }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof TeamError) return signInError(error.status, error.code, error.message);
    return appSignInErrorResponse(error, withRequestLogger(request), 'declining team invitation failed');
  }
}
