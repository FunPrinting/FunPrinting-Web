import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withRequestLogger } from '@/lib/logger';
import { checkRateLimit, getClientIdentifier, otpVerifyRateLimit } from '@/lib/ratelimit';
import { verifyOtp } from '@/lib/otp-store';
import { findOrCreateEmailUser } from '@/lib/accounts';
import { issueAppSession } from '@/lib/appSignIn/service';
import { appFields, appSignInErrorResponse, invalidRequest, NO_STORE, signInError } from '@/lib/appSignIn/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  email: z.string().trim().toLowerCase().max(254).email(),
  otp: z.string().trim().regex(/^\d{6}$/),
  ...appFields,
});

/**
 * POST /api/mobile/auth/verify-otp
 *   { email, otp, app: 'customer'|'partner', platform: 'android'|'ios'|'desktop', deviceName?, appVersion? }
 * The code comes from POST /api/auth/send-otp { email, purpose: 'app_signin' }.
 * → the app session (docs/APP_SIGNIN.md). A new email gets a verified customer account.
 */
export async function POST(request: NextRequest) {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidRequest('Enter your email and the 6-digit code.');
  const body = parsed.data;
  const ip = getClientIdentifier(request);

  // Per IP and per email, fail closed (like the website's code check)
  const ipLimited = await checkRateLimit(otpVerifyRateLimit, `app-otp-ip:${ip}`, { failClosed: true });
  if (ipLimited) return ipLimited;
  const emailLimited = await checkRateLimit(otpVerifyRateLimit, `app-otp-email:${body.email}`, { failClosed: true });
  if (emailLimited) return emailLimited;

  const log = withRequestLogger(request);
  try {
    const check = await verifyOtp(body.email, body.otp, 'app_signin');
    if (!check.ok) {
      if (check.reason === 'too_many_attempts') return signInError(429, 'too_many_attempts', 'Too many wrong codes. Request a new code.');
      if (check.reason === 'not_found') return signInError(401, 'otp_expired', 'This code has expired or was already used. Request a new code.');
      return signInError(401, 'invalid_otp', 'That code is not right. Check the email and try again.', { attemptsLeft: check.attemptsLeft });
    }
    const user = await findOrCreateEmailUser(body.email);
    const session = await issueAppSession(user, { app: body.app, platform: body.platform, deviceName: body.deviceName, appVersion: body.appVersion, ip });
    return NextResponse.json(session, { headers: NO_STORE });
  } catch (error) {
    return appSignInErrorResponse(error, log, 'app email sign-in failed');
  }
}
