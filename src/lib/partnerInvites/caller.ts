import 'server-only';
import { NextResponse } from 'next/server';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';
import { getSessionUser, resolvePartnerRequest } from '@/lib/authz';
import { signInError } from '@/lib/appSignIn/http';
import { isOnboardingTokenShape, OnboardingTokenError, verifyOnboardingToken, type OnboardingClaims } from '@/lib/partnerOnboarding/token';
import { provenEmail } from '@/lib/partnerTeam';
import type { AccountUser } from '@/lib/accounts';

export interface InviteCaller {
  user: AccountUser & { _id: unknown };
  id: string;
  email: string;
  /** Set when the partner app calls with the onboarding token from the not_a_partner answer. */
  claims: OnboardingClaims | null;
}

/**
 * Who is answering an invitation (docs/PARTNER_TEAM.md): the partner app with an onboarding
 * token (identity just proven at sign-in), a partner app session, or the website session.
 * The email must be proven (verified or Google): invitations are bound to it.
 */
export async function resolveInviteCaller(request: Request): Promise<InviteCaller | NextResponse> {
  await connectDB();
  const bearer = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get('authorization') || '')?.[1];
  let userId: string | null = null;
  let claims: OnboardingClaims | null = null;
  if (bearer && isOnboardingTokenShape(bearer)) {
    try {
      claims = verifyOnboardingToken(bearer);
    } catch (error) {
      if (error instanceof OnboardingTokenError && error.reason === 'expired') return signInError(401, 'onboarding_expired', 'This sign-in has expired. Sign in again.');
      return signInError(401, 'invalid_token', 'Sign in again.');
    }
    userId = claims.sub;
  } else if (bearer) {
    const resolved = await resolvePartnerRequest(request, { allowMissing: true, allowInactive: true });
    if (resolved instanceof NextResponse) return resolved;
    userId = resolved.userId;
  } else {
    const session = await getSessionUser();
    if (!session?.id) return signInError(401, 'invalid_token', 'Sign in first.');
    userId = session.id;
  }
  if (!userId || !/^[0-9a-fA-F]{24}$/.test(userId)) return signInError(401, 'invalid_token', 'Sign in again.');
  const user = await User.findById(userId).select('_id email name role').lean<(AccountUser & { _id: unknown }) | null>();
  if (!user) return signInError(401, 'invalid_token', 'Sign in again.');
  if (claims && String(user.email).toLowerCase() !== claims.email) return signInError(401, 'invalid_token', 'Sign in again.');
  const email = claims ? claims.email : await provenEmail(userId);
  if (!email) return signInError(403, 'email_not_verified', 'Verify your email first: sign in with an email code or Google.');
  return { user, id: userId, email, claims };
}

export function inviteRef(body: unknown): { id?: string; token?: string } | null {
  if (!body || typeof body !== 'object') return null;
  const { id, token } = body as { id?: unknown; token?: unknown };
  if (typeof token === 'string' && token.length >= 20 && token.length <= 100) return { token };
  if (typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id)) return { id };
  return null;
}
