import crypto from 'crypto';

/**
 * Partner onboarding token (docs/PAYOUTS.md, docs/APP_SIGNIN.md).
 *
 * Handed to the partner app when a signed-in user has no shop yet (403 not_a_partner),
 * after the identity was proven (email code or Google). The app sends it to
 * POST /api/partner/register as `Authorization: Bearer <token>`.
 *
 * Format: `po1.<base64url(JSON claims)>.<base64url(HMAC-SHA256)>`. The key is derived from
 * NEXTAUTH_SECRET for this purpose only, so the token is never valid as a NextAuth JWT or a
 * partner token (it is not a JWT at all). Claims: purpose, sub (User._id), email, platform,
 * iat, exp (30 minutes).
 */

export const ONBOARDING_PURPOSE = 'partner_onboarding';
export const ONBOARDING_TTL_SECONDS = 30 * 60;
const PREFIX = 'po1';

export type OnboardingPlatform = 'android' | 'ios' | 'desktop';

export interface OnboardingClaims {
  purpose: typeof ONBOARDING_PURPOSE;
  sub: string;
  email: string;
  platform: OnboardingPlatform;
  iat: number;
  exp: number;
}

export class OnboardingTokenError extends Error {
  constructor(message: string, public readonly reason: 'not_configured' | 'invalid' | 'expired') {
    super(message);
    this.name = 'OnboardingTokenError';
  }
}

function key(): Buffer {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret || secret.length < 16) throw new OnboardingTokenError('NEXTAUTH_SECRET is not configured', 'not_configured');
  return crypto.createHmac('sha256', secret).update('funprinting:partner_onboarding:v1').digest();
}

const sign = (payload: string) => crypto.createHmac('sha256', key()).update(`${PREFIX}.${payload}`).digest('base64url');

export function issueOnboardingToken(
  user: { id: string; email: string },
  platform: OnboardingPlatform,
  now = Date.now()
): { token: string; expiresAt: string } {
  const iat = Math.floor(now / 1000);
  const claims: OnboardingClaims = { purpose: ONBOARDING_PURPOSE, sub: user.id, email: user.email.toLowerCase(), platform, iat, exp: iat + ONBOARDING_TTL_SECONDS };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return { token: `${PREFIX}.${payload}.${sign(payload)}`, expiresAt: new Date(claims.exp * 1000).toISOString() };
}

/** Checks signature, purpose and expiry. Throws OnboardingTokenError. */
export function verifyOnboardingToken(token: string, now = Date.now()): OnboardingClaims {
  if (typeof token !== 'string' || token.length > 2000) throw new OnboardingTokenError('Invalid onboarding token', 'invalid');
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== PREFIX) throw new OnboardingTokenError('Invalid onboarding token', 'invalid');
  const expected = Buffer.from(sign(parts[1]));
  const actual = Buffer.from(parts[2]);
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) throw new OnboardingTokenError('Invalid onboarding token', 'invalid');
  let claims: OnboardingClaims;
  try {
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as OnboardingClaims;
  } catch {
    throw new OnboardingTokenError('Invalid onboarding token', 'invalid');
  }
  if (claims.purpose !== ONBOARDING_PURPOSE || typeof claims.sub !== 'string' || !claims.sub || typeof claims.email !== 'string' || typeof claims.exp !== 'number') {
    throw new OnboardingTokenError('Invalid onboarding token', 'invalid');
  }
  if (claims.exp * 1000 <= now) throw new OnboardingTokenError('This sign-in has expired. Sign in again.', 'expired');
  if (!['android', 'ios', 'desktop'].includes(claims.platform)) claims.platform = 'android';
  return claims;
}

/** True if the string looks like an onboarding token (for routing only; not verified). */
export const isOnboardingTokenShape = (token: string | null | undefined): token is string => typeof token === 'string' && token.startsWith(`${PREFIX}.`);
