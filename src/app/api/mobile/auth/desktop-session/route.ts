import { NextRequest, NextResponse } from 'next/server';
import jwt from 'jsonwebtoken';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';
import CustomerDevice from '@/models/CustomerDevice';
import { withRequestLogger } from '@/lib/logger';
import { appSignInRateLimit, checkRateLimit, getClientIdentifier } from '@/lib/ratelimit';
import {
  CUSTOMER_ACCESS_TYP,
  CustomerAuthError,
  isCustomerDeviceActive,
  revokeCustomerDevice,
  verifyCustomerAccessToken,
} from '@/lib/customerAuth/service';
import { mintWebSessionCookie } from '@/lib/appSignIn/webSession';
import { isHttps } from '@/lib/appSignIn/browser';
import { appSignInErrorResponse, NO_STORE, signInError } from '@/lib/appSignIn/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/mobile/auth/desktop-session
 * Authorization: Bearer <customer accessToken from a platform 'desktop' sign-in>
 *
 * For the customer desktop app (the website in an Electron window): turns the app session
 * into the website's own NextAuth session cookie (Set-Cookie, same name, claims, lifetime
 * and domain as a website sign-in). One-shot: the desktop device is signed out here, so the
 * refresh token from the sign-in stops working at once (the app's follow-up
 * /api/customer/device-auth/logout call is then a no-op and may answer 401).
 * → { success: true, user: { id, email, name }, expires }
 * Errors: 401 invalid_token (missing, expired, partner or other token), 401 device_signed_out,
 *         403 not_desktop (device was not signed in with platform 'desktop').
 */
export async function POST(request: NextRequest) {
  const limited = await checkRateLimit(appSignInRateLimit, `desktop-session:${getClientIdentifier(request)}`);
  if (limited) return limited;

  const token = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get('authorization') || '')?.[1];
  if (!token) return signInError(401, 'invalid_token', 'Sign in again.');
  let typ: unknown;
  try {
    typ = (jwt.decode(token) as { typ?: unknown } | null)?.typ;
  } catch {
    typ = undefined;
  }
  // Only customer app tokens; partner tokens and website JWTs never get a website cookie here
  if (typ !== CUSTOMER_ACCESS_TYP) return signInError(401, 'invalid_token', 'Sign in again.');

  const log = withRequestLogger(request);
  try {
    let claims;
    try {
      claims = verifyCustomerAccessToken(token);
    } catch (error) {
      if (error instanceof CustomerAuthError && error.status === 401) return signInError(401, 'invalid_token', 'Sign in again.');
      throw error;
    }
    if (!(await isCustomerDeviceActive(claims.deviceId, claims.userId))) {
      return signInError(401, 'device_signed_out', 'This sign-in has ended. Sign in again.');
    }
    await connectDB();
    const device = await CustomerDevice.findOne({ deviceId: claims.deviceId, userId: claims.userId }).select('platform').lean<{ platform: string } | null>();
    if (!device || device.platform !== 'desktop') {
      return signInError(403, 'not_desktop', 'Only the FunPrinting desktop app can open a website session this way.');
    }
    const user = await User.findById(claims.userId).select('_id email name role profilePicture').lean<{
      _id: unknown;
      email: string;
      name?: string;
      role?: string;
      profilePicture?: string;
    } | null>();
    if (!user) return signInError(401, 'invalid_token', 'This account no longer exists.');

    // One-shot: only the request that signs the device out gets the cookie
    if (!(await revokeCustomerDevice(claims.deviceId, 'exchanged for a website session (desktop app)'))) {
      return signInError(401, 'device_signed_out', 'This sign-in has ended. Sign in again.');
    }

    const cookie = await mintWebSessionCookie(user, {
      host: request.headers.get('x-forwarded-host') || request.headers.get('host'),
      https: isHttps(request),
    });
    const res = NextResponse.json(
      { success: true, user: { id: String(user._id), email: user.email, name: user.name || '' }, expires: cookie.options.expires.toISOString() },
      { headers: NO_STORE }
    );
    res.cookies.set(cookie.name, cookie.value, cookie.options);
    log.info({ userId: String(user._id), deviceId: claims.deviceId }, 'desktop app opened a website session');
    return res;
  } catch (error) {
    return appSignInErrorResponse(error, log, 'desktop website session failed');
  }
}
