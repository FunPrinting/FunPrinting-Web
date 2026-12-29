import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withRequestLogger } from '@/lib/logger';
import { appSignInRateLimit, checkRateLimit, getClientIdentifier } from '@/lib/ratelimit';
import { verifyGoogleIdToken, type GoogleVerifyFailure } from '@/lib/appSignIn/googleIdToken';
import { findOrCreateGoogleUser } from '@/lib/accounts';
import { issueAppSession } from '@/lib/appSignIn/service';
import { appFields, appSignInErrorResponse, invalidRequest, NO_STORE, signInError } from '@/lib/appSignIn/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  idToken: z.string().trim().min(100).max(4096),
  ...appFields,
});

const FAILURES: Record<GoogleVerifyFailure, [number, string]> = {
  not_configured: [503, 'Google sign-in is not set up on the server yet. Use an email code.'],
  keys_unavailable: [503, 'Google sign-in could not be checked right now. Try again, or use an email code.'],
  wrong_audience: [401, "This app's Google client does not match the server."],
  expired: [401, 'Google sign-in took too long. Please try again.'],
  email_not_verified: [401, 'Your Google account email is not verified.'],
  invalid: [401, 'Google sign-in could not be verified. Please try again.'],
};

/**
 * POST /api/mobile/auth/google/native
 *   { idToken, app: 'customer'|'partner', platform: 'android'|'ios'|'desktop', deviceName?, appVersion? }
 * The app's native Google sign-in gives a Google ID token (audience GOOGLE_CLIENT_ID, the web
 * client passed as serverClientId/webClientId). Verified, then the user is found or created
 * exactly like the website's Google sign-in, and the app session is returned.
 * Errors: 503 not_configured | keys_unavailable; 401 wrong_audience | expired | email_not_verified | invalid.
 */
export async function POST(request: NextRequest) {
  const ip = getClientIdentifier(request);
  const limited = await checkRateLimit(appSignInRateLimit, `google-native:${ip}`);
  if (limited) return limited;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidRequest('Invalid Google sign-in.');
  const body = parsed.data;
  const log = withRequestLogger(request);

  const verified = await verifyGoogleIdToken(body.idToken);
  if (!verified.ok) {
    // The project number of the client the token was made for (public) helps fix setup mistakes
    log.warn({ reason: verified.reason, audProject: verified.aud?.split('-')[0] }, 'native google sign-in rejected');
    const [status, message] = FAILURES[verified.reason];
    return signInError(status, verified.reason, message);
  }

  try {
    const { sub, email, name, picture } = verified.claims;
    const user = await findOrCreateGoogleUser({ email, name, image: picture, providerAccountId: sub });
    const session = await issueAppSession(user, { app: body.app, platform: body.platform, deviceName: body.deviceName, appVersion: body.appVersion, ip });
    return NextResponse.json(session, { headers: NO_STORE });
  } catch (error) {
    return appSignInErrorResponse(error, log, 'native google sign-in failed');
  }
}
