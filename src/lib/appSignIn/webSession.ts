import 'server-only';
import type { JWT } from 'next-auth/jwt';
import { encode } from 'next-auth/jwt';
import type { NextAuthOptions, User as NextAuthUser } from 'next-auth';
import { getAuthOptions } from '@/lib/auth';

/**
 * Builds the NextAuth session cookie for a user, the same cookie a website sign-in sets:
 * - claims: NextAuth's default token { name, email, picture, sub } passed through the jwt
 *   callback of src/lib/auth.ts (adds id, image, role), encoded with next-auth/jwt `encode`
 *   (NEXTAUTH_SECRET, same maxAge),
 * - name, Secure flag and Domain from getAuthOptions(host).cookies (COOKIE_DOMAIN logic), or
 *   NextAuth's defaults: `__Secure-next-auth.session-token` on https.
 */
export interface WebSessionCookie {
  name: string;
  value: string;
  options: { httpOnly: true; sameSite: 'lax'; path: '/'; secure: boolean; domain?: string; expires: Date };
}

const DEFAULT_MAX_AGE = 30 * 24 * 60 * 60; // NextAuth's default session.maxAge

export async function mintWebSessionCookie(
  user: { _id: unknown; email: string; name?: string; profilePicture?: string; role?: string },
  request: { host: string | null; https: boolean }
): Promise<WebSessionCookie> {
  const options: NextAuthOptions = getAuthOptions(request.host);
  const secret = options.secret || process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error('NEXTAUTH_SECRET is not set');
  const maxAge = options.session?.maxAge ?? DEFAULT_MAX_AGE;

  const id = String(user._id);
  // The user object the Credentials provider's authorize() returns in src/lib/auth.ts
  const signInUser = { id, email: user.email, name: user.name, image: user.profilePicture, role: user.role } as NextAuthUser;
  // What NextAuth starts every new token with (next-auth/core/lib/callback-handler)
  const defaultToken: JWT = { name: signInUser.name, email: signInUser.email, picture: signInUser.image, sub: id };
  const jwtCallback = options.callbacks?.jwt;
  const token: JWT = jwtCallback
    ? await jwtCallback({ token: defaultToken, user: signInUser, account: null, trigger: 'signIn', isNewUser: false })
    : defaultToken;

  const value = await encode({ token, secret, maxAge });

  const configured = options.cookies?.sessionToken;
  const nextAuthUrl = process.env.NEXTAUTH_URL;
  const secure = configured ? Boolean(configured.options.secure) : nextAuthUrl ? nextAuthUrl.startsWith('https://') : request.https;
  const name = configured?.name ?? `${secure ? '__Secure-' : ''}next-auth.session-token`;
  const domain = typeof configured?.options.domain === 'string' ? configured.options.domain : undefined;

  return {
    name,
    value,
    options: { httpOnly: true, sameSite: 'lax', path: '/', secure, ...(domain ? { domain } : {}), expires: new Date(Date.now() + maxAge * 1000) },
  };
}
