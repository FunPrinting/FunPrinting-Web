import { NextRequest, NextResponse } from 'next/server';
import { previewInvite } from '@/lib/partnerTeam';
import { appSignInRateLimit, checkRateLimit, getClientIdentifier } from '@/lib/ratelimit';

export const dynamic = 'force-dynamic';

/**
 * GET /api/partner/invites/preview?token= (no sign-in) → { invite: { shopName, email (masked),
 * invitedBy, expiresAt, status: 'pending'|'expired'|'closed' } } or 404 invite_not_found.
 * Shows nothing that grants access: accepting needs a sign-in with the invited email.
 */
export async function GET(request: NextRequest) {
  const limited = await checkRateLimit(appSignInRateLimit, `invite-preview:${getClientIdentifier(request)}`);
  if (limited) return limited;
  const invite = await previewInvite(request.nextUrl.searchParams.get('token') || '');
  if (!invite) return NextResponse.json({ success: false, code: 'invite_not_found', error: 'This invitation link is not valid.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return NextResponse.json({ invite }, { headers: { 'Cache-Control': 'no-store' } });
}
