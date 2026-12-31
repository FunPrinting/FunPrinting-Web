import { NextRequest, NextResponse } from 'next/server';
import { invitesForEmail } from '@/lib/partnerTeam';
import { resolveInviteCaller } from '@/lib/partnerInvites/caller';

export const dynamic = 'force-dynamic';

/** GET /api/partner/invites → { invites: [{ id, shopName, invitedBy, expiresAt }] } for the caller's proven email. */
export async function GET(request: NextRequest) {
  const caller = await resolveInviteCaller(request);
  if (caller instanceof NextResponse) return caller;
  return NextResponse.json({ invites: await invitesForEmail(caller.email) }, { headers: { 'Cache-Control': 'no-store' } });
}
