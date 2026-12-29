import { NextRequest, NextResponse } from 'next/server';
import { withRequestLogger } from '@/lib/logger';
import { appSignInRateLimit, checkRateLimit, getClientIdentifier } from '@/lib/ratelimit';
import { isAllowedAppRedirect, isSignInApp, isValidAppState } from '@/lib/appSignIn/redirect';
import { FLOW_COOKIE, FLOW_COOKIE_PATH, FLOW_TTL_SECONDS, startFlow } from '@/lib/appSignIn/service';
import { appRedirect, isHttps } from '@/lib/appSignIn/browser';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/mobile/auth/google/start?app=customer|partner&redirect_uri=<allowlisted>&state=<app's random>
 *
 * Browser fallback for Google sign-in (opened in the system browser / auth session sheet).
 * Saves the flow (10 min) under a random id in an HttpOnly cookie of this browser, then runs
 * the website's normal NextAuth Google sign-in (/auth/app-signin) with
 * callbackUrl=/api/mobile/auth/google/complete, which redirects to
 * redirect_uri?code=<60 s one-time code>&state=<state>.
 *
 * A bad app, redirect_uri or state gets a 400 page and never a redirect (no open redirect).
 */
export async function GET(request: NextRequest) {
  const limited = await checkRateLimit(appSignInRateLimit, `google-start:${getClientIdentifier(request)}`);
  if (limited) return limited;

  const params = request.nextUrl.searchParams;
  const app = params.get('app');
  const redirectUri = params.get('redirect_uri');
  const state = params.get('state');
  if (!isSignInApp(app) || !isAllowedAppRedirect(app, redirectUri) || !isValidAppState(state)) {
    return new NextResponse('This sign-in link is not from a FunPrinting app. Start the sign-in from the app again.', {
      status: 400,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  if (!process.env.GOOGLE_CLIENT_ID?.trim() || !process.env.GOOGLE_CLIENT_SECRET?.trim()) {
    return appRedirect(redirectUri, { error: 'not_configured', state });
  }

  let flowId: string;
  try {
    flowId = await startFlow({ app, redirectUri, state });
  } catch (error) {
    withRequestLogger(request).error({ err: error }, 'google app sign-in start failed');
    return appRedirect(redirectUri, { error: 'server_error', state });
  }

  const res = NextResponse.redirect(new URL('/auth/app-signin', request.nextUrl.origin), 302);
  res.headers.set('Cache-Control', 'no-store');
  res.cookies.set(FLOW_COOKIE, flowId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps(request),
    path: FLOW_COOKIE_PATH,
    maxAge: FLOW_TTL_SECONDS,
  });
  return res;
}
