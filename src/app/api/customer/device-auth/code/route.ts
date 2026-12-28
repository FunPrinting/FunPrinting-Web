import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSessionUser } from '@/lib/authz';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';
import { withRequestLogger } from '@/lib/logger';
import { checkRateLimit, customerDeviceAuthRateLimit, getClientIdentifier } from '@/lib/ratelimit';
import { isAllowedCustomerRedirect, isValidCodeChallenge, isValidState } from '@/lib/customerAuth/redirect';
import { issueCustomerAuthCode } from '@/lib/customerAuth/service';
import { customerAuthErrorResponse, invalidRequest } from '@/lib/customerAuth/http';

export const runtime = 'nodejs';

const bodySchema = z.object({
  code_challenge: z.string().refine(isValidCodeChallenge),
  code_challenge_method: z.literal('S256').optional(),
  state: z.string().refine(isValidState),
  redirect_uri: z.string().max(300),
  deviceName: z.string().trim().max(100).optional(),
  platform: z.string().trim().max(20).optional(),
});

/**
 * POST /api/customer/device-auth/code — called by /customer/app-auth in the customer's
 * signed-in browser (NextAuth session only, never a bearer token).
 *   { code_challenge, code_challenge_method?: 'S256', state, redirect_uri, deviceName?, platform? }
 * → { code }: one-time, 60 s, bound to the PKCE challenge and this user.
 */
export async function POST(request: NextRequest) {
  // JSON only: blocks cross-site form posts (text/plain), on top of the SameSite cookie
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) {
    return NextResponse.json({ error: 'invalid_request', error_description: 'Content-Type must be application/json' }, { status: 415 });
  }
  const limited = await checkRateLimit(customerDeviceAuthRateLimit, `customer-code:${getClientIdentifier(request)}`);
  if (limited) return limited;
  const sessionUser = await getSessionUser();
  if (!sessionUser) return NextResponse.json({ error: 'login_required', error_description: 'Please sign in' }, { status: 401 });

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidRequest('This sign-in link is not from the FunPrinting app. Open the sign-in from the app again.');
  if (!isAllowedCustomerRedirect(parsed.data.redirect_uri)) {
    return invalidRequest('This sign-in link is not from the FunPrinting app. Open the sign-in from the app again.');
  }

  const log = withRequestLogger(request);
  try {
    await connectDB();
    const dbUser = /^[0-9a-fA-F]{24}$/.test(sessionUser.id)
      ? await User.findById(sessionUser.id).select('_id').lean<{ _id: unknown } | null>()
      : await User.findOne({ email: sessionUser.email }).select('_id').lean<{ _id: unknown } | null>();
    if (!dbUser) return NextResponse.json({ error: 'login_required', error_description: 'Please sign in again' }, { status: 401 });
    const code = await issueCustomerAuthCode({
      userId: String(dbUser._id),
      challenge: parsed.data.code_challenge,
      redirectUri: parsed.data.redirect_uri,
      deviceName: parsed.data.deviceName,
      platform: parsed.data.platform,
    });
    return NextResponse.json({ success: true, code }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return customerAuthErrorResponse(error, log, 'customer sign-in code failed');
  }
}
