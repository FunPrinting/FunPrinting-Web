import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';
import { getSessionUser } from '@/lib/authz';
import { withRequestLogger } from '@/lib/logger';
import { appSignInRateLimit, checkRateLimit, getClientIdentifier } from '@/lib/ratelimit';
import { AppSignInError, partnerSessionBody } from '@/lib/appSignIn/service';
import { appSignInErrorResponse, NO_STORE, signInError } from '@/lib/appSignIn/http';
import { DeviceAuthError, issuePartnerSession } from '@/lib/partnerAuth/service';
import { isAppTooOld } from '@/lib/partnerAuth/appVersion';
import { isOnboardingTokenShape, OnboardingTokenError, verifyOnboardingToken } from '@/lib/partnerOnboarding/token';
import { registerIssue, registerPartnerSchema } from '@/lib/partnerOnboarding/validation';
import { registerPartner } from '@/lib/partnerOnboarding/register';
import type { AccountUser } from '@/lib/accounts';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = registerPartnerSchema.extend({
  deviceName: z.string().trim().max(100).optional(),
  appVersion: z.string().trim().max(40).optional(),
});

/**
 * POST /api/partner/register (docs/PAYOUTS.md)
 *   Authorization: Bearer <onboardingToken from the 403 not_a_partner sign-in answer>
 *   or the website's NextAuth session (partner dashboard).
 *   { shopName, ownerName, phone, address: { line1, line2?, city, state, pincode }, location?: { lat, lng },
 *     deviceName?, appVersion? }
 *
 * Creates the shop waiting for approval (src/lib/partnerOnboarding/register.ts).
 * App: 201 { success: true, session } — session is exactly the verify-otp partner session.
 *      Already registered: 200 { success: true, session } (safe retry), or 409 already_partner
 *      when the shop was deactivated.
 * Web: 201 { success: true, session: null, partner }; already registered: 409 already_partner.
 * Errors: 400 invalid_request { field? }, 401 invalid_token | onboarding_expired, 429.
 * Request bodies are never logged.
 */
export async function POST(request: NextRequest) {
  const ip = getClientIdentifier(request);
  const limited = await checkRateLimit(appSignInRateLimit, `partner-register:${ip}`);
  if (limited) return limited;
  const header = request.headers.get('authorization');
  const bearer = /^Bearer\s+(\S+)\s*$/i.exec(header || '')?.[1];
  if (header && !isOnboardingTokenShape(bearer)) return signInError(401, 'invalid_token', 'Sign in again.');

  const log = withRequestLogger(request);
  let claims: ReturnType<typeof verifyOnboardingToken> | null = null;
  if (bearer) {
    try {
      claims = verifyOnboardingToken(bearer);
    } catch (error) {
      if (error instanceof OnboardingTokenError && error.reason === 'expired') return signInError(401, 'onboarding_expired', 'This sign-in has expired. Sign in again.');
      if (error instanceof OnboardingTokenError && error.reason === 'not_configured') {
        log.error({ err: error }, 'partner register: not configured');
        return signInError(503, 'not_configured', 'Sign-up is not set up on the server yet.');
      }
      return signInError(401, 'invalid_token', 'Sign in again.');
    }
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const { field, error } = registerIssue(parsed.error);
    return signInError(400, 'invalid_request', error, field ? { field } : {});
  }
  const { deviceName, appVersion, ...input } = parsed.data;

  try {
    await connectDB();
    let user: AccountUser | null = null;
    if (claims) {
      user = await User.findById(claims.sub).select('_id email name role').lean<AccountUser | null>();
      if (!user || String(user.email).toLowerCase() !== claims.email) return signInError(401, 'invalid_token', 'Sign in again.');
    } else {
      const sessionUser = await getSessionUser();
      if (!sessionUser) return signInError(401, 'invalid_token', 'Sign in first.');
      user = /^[0-9a-fA-F]{24}$/.test(sessionUser.id)
        ? await User.findById(sessionUser.id).select('_id email name role').lean<AccountUser | null>()
        : await User.findOne({ email: sessionUser.email }).select('_id email name role').lean<AccountUser | null>();
      if (!user) return signInError(401, 'invalid_token', 'Sign in first.');
    }
    const userId = String(user._id);

    if (claims) {
      const devicePlatform = claims.platform === 'desktop' ? 'desktop' : 'mobile';
      const versionHeaders = new Headers({ 'x-app-platform': devicePlatform, ...(appVersion ? { 'x-app-version': appVersion } : {}) });
      if (isAppTooOld(versionHeaders)) {
        return signInError(426, 'upgrade_required', 'This version of the FunPrinting app is no longer supported. Please update it.');
      }
      const { partner, created } = await registerPartner(userId, input);
      if (!partner.isActive && !partner.pendingApproval) {
        return signInError(409, 'already_partner', 'This account already has a print shop. Contact support to reactivate it.');
      }
      let pair;
      try {
        pair = await issuePartnerSession({ partnerId: String(partner._id), userId, deviceName, platform: devicePlatform, appVersion, ip });
      } catch (error) {
        if (error instanceof DeviceAuthError) throw new AppSignInError(error.message, error.status, error.code);
        throw error;
      }
      return NextResponse.json({ success: true, session: partnerSessionBody(pair, user) }, { status: created ? 201 : 200, headers: NO_STORE });
    }

    const { partner, created } = await registerPartner(userId, input);
    if (!created) return signInError(409, 'already_partner', 'This account already has a print shop.');
    return NextResponse.json({ success: true, session: null, partner }, { status: 201, headers: NO_STORE });
  } catch (error) {
    return appSignInErrorResponse(error, log, 'partner registration failed');
  }
}
