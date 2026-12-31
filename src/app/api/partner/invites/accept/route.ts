import { NextRequest, NextResponse } from 'next/server';
import { withRequestLogger } from '@/lib/logger';
import { appSignInRateLimit, checkRateLimit, getClientIdentifier } from '@/lib/ratelimit';
import { AppSignInError, partnerSessionBody } from '@/lib/appSignIn/service';
import { appSignInErrorResponse, NO_STORE, signInError } from '@/lib/appSignIn/http';
import { DeviceAuthError, issuePartnerSession } from '@/lib/partnerAuth/service';
import { isAppTooOld } from '@/lib/partnerAuth/appVersion';
import { acceptInvite, TeamError } from '@/lib/partnerTeam';
import { inviteRef, resolveInviteCaller } from '@/lib/partnerInvites/caller';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/partner/invites/accept { id } | { token }, plus deviceName?, appVersion? (app)
 * (docs/PARTNER_TEAM.md). The caller must be signed in with the invited email.
 * App with the onboarding token: 200 { success, session } (a partner session for the shop).
 * Website: 200 { success, session: null, partnerId }.
 * Errors { success:false, code, error }: 400 invalid_request, 401, 403 wrong_email |
 * email_not_verified, 404 invite_not_found, 409 already_partner | email_in_use | team_full,
 * 410 invite_expired, 426, 429.
 */
export async function POST(request: NextRequest) {
  const ip = getClientIdentifier(request);
  const limited = await checkRateLimit(appSignInRateLimit, `invite-accept:${ip}`);
  if (limited) return limited;
  const log = withRequestLogger(request);
  const body = await request.json().catch(() => null);
  const ref = inviteRef(body);
  if (!ref) return signInError(400, 'invalid_request', 'Missing invitation.');
  const deviceName = typeof body?.deviceName === 'string' ? body.deviceName.slice(0, 100) : undefined;
  const appVersion = typeof body?.appVersion === 'string' ? body.appVersion.slice(0, 40) : undefined;
  try {
    const caller = await resolveInviteCaller(request);
    if (caller instanceof NextResponse) return caller;
    if (caller.claims) {
      const devicePlatform = caller.claims.platform === 'desktop' ? 'desktop' : 'mobile';
      const versionHeaders = new Headers({ 'x-app-platform': devicePlatform, ...(appVersion ? { 'x-app-version': appVersion } : {}) });
      if (isAppTooOld(versionHeaders)) return signInError(426, 'upgrade_required', 'This version of the FunPrinting app is no longer supported. Please update it.');
    }
    const { partnerId } = await acceptInvite(ref, { id: caller.id, email: caller.email });
    if (!caller.claims) return NextResponse.json({ success: true, session: null, partnerId }, { headers: NO_STORE });
    let pair;
    try {
      pair = await issuePartnerSession({ partnerId, userId: caller.id, deviceName, platform: caller.claims.platform === 'desktop' ? 'desktop' : 'mobile', appVersion, ip });
    } catch (error) {
      if (error instanceof DeviceAuthError) throw new AppSignInError(error.message, error.status, error.code);
      throw error;
    }
    return NextResponse.json({ success: true, session: partnerSessionBody(pair, caller.user) }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof TeamError) return signInError(error.status, error.code, error.message);
    return appSignInErrorResponse(error, log, 'accepting team invitation failed');
  }
}
