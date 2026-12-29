import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';
import { withRequestLogger } from '@/lib/logger';
import { appSignInRateLimit, checkRateLimit, getClientIdentifier } from '@/lib/ratelimit';
import { consumeBrowserCode, issueAppSession } from '@/lib/appSignIn/service';
import { redirectMatchesPlatform } from '@/lib/appSignIn/redirect';
import type { AccountUser } from '@/lib/accounts';
import { appFields, appSignInErrorResponse, invalidRequest, NO_STORE, signInError } from '@/lib/appSignIn/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  code: z.string().trim().min(20).max(100),
  redirectUri: z.string().max(200),
  ...appFields,
});

/**
 * POST /api/mobile/auth/google/exchange
 *   { code, redirectUri, app, platform, deviceName?, appVersion? }
 * Consumes the 60 s single-use code from the browser sign-in. `app` and `redirectUri` must be
 * the ones the sign-in was started with (the code is spent either way).
 * → the app session. 401 invalid_code when expired, used, or for another app / redirect URI.
 */
export async function POST(request: NextRequest) {
  const ip = getClientIdentifier(request);
  const limited = await checkRateLimit(appSignInRateLimit, `google-exchange:${ip}`);
  if (limited) return limited;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidRequest('Invalid Google sign-in code.');
  const body = parsed.data;
  if (!redirectMatchesPlatform(body.redirectUri, body.platform)) return invalidRequest('This sign-in code is for another app.');

  const log = withRequestLogger(request);
  try {
    const record = await consumeBrowserCode(body.code, body.app, body.redirectUri);
    if (!record) return signInError(401, 'invalid_code', 'Google sign-in expired or was already used. Please try again.');
    await connectDB();
    const user = await User.findById(record.userId).select('_id email name role').lean<AccountUser | null>();
    if (!user) return signInError(401, 'invalid_code', 'Account not found. Try signing in again.');
    const session = await issueAppSession(user, { app: body.app, platform: body.platform, deviceName: body.deviceName, appVersion: body.appVersion, ip });
    return NextResponse.json(session, { headers: NO_STORE });
  } catch (error) {
    return appSignInErrorResponse(error, log, 'google app sign-in exchange failed');
  }
}
