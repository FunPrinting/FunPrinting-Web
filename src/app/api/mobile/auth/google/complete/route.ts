import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/authz';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';
import { withRequestLogger } from '@/lib/logger';
import { consumeFlow, FLOW_COOKIE, FLOW_COOKIE_PATH, issueBrowserCode } from '@/lib/appSignIn/service';
import { appRedirect, isHttps } from '@/lib/appSignIn/browser';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function expiredPage(): NextResponse {
  return new NextResponse('This sign-in has expired or was already used. Go back to the FunPrinting app and try again.', {
    status: 400,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

/**
 * GET /api/mobile/auth/google/complete — NextAuth's callbackUrl after the Google sign-in that
 * /api/mobile/auth/google/start began. Needs the flow cookie set by /start in this same
 * browser (single use), and the NextAuth session that the Google sign-in just created.
 * Redirects to the flow's redirect_uri with ?code=<60 s single-use code>&state=<state>,
 * or ?error=login_required&state=<state>.
 */
export async function GET(request: NextRequest) {
  const flow = await consumeFlow(request.cookies.get(FLOW_COOKIE)?.value).catch(() => null);
  const clear = (res: NextResponse) => {
    res.cookies.set(FLOW_COOKIE, '', { httpOnly: true, sameSite: 'lax', secure: isHttps(request), path: FLOW_COOKIE_PATH, maxAge: 0 });
    return res;
  };
  if (!flow) return clear(expiredPage());

  const log = withRequestLogger(request);
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser) return clear(appRedirect(flow.redirectUri, { error: 'login_required', state: flow.state }));
    await connectDB();
    const dbUser = /^[0-9a-fA-F]{24}$/.test(sessionUser.id)
      ? await User.findById(sessionUser.id).select('_id').lean<{ _id: unknown } | null>()
      : await User.findOne({ email: sessionUser.email }).select('_id').lean<{ _id: unknown } | null>();
    if (!dbUser) return clear(appRedirect(flow.redirectUri, { error: 'login_required', state: flow.state }));

    const code = await issueBrowserCode({ userId: String(dbUser._id), app: flow.app, redirectUri: flow.redirectUri });
    return clear(appRedirect(flow.redirectUri, { code, state: flow.state }));
  } catch (error) {
    log.error({ err: error }, 'google app sign-in completion failed');
    return clear(appRedirect(flow.redirectUri, { error: 'server_error', state: flow.state }));
  }
}
