import { NextRequest, NextResponse } from 'next/server';
import { resolvePartnerRequest } from '@/lib/authz';
import { checkRateLimit, teamRateLimit } from '@/lib/ratelimit';
import { inviteTeamMember, removeTeamMember, TeamError, teamView } from '@/lib/partnerTeam';

/**
 * Shop team (docs/PARTNER_TEAM.md).
 *   GET    → { team: { owner:{email,name}, members:[{email,addedAt}], invites:[{email,invitedAt,expiresAt,expired}], limit, role } }
 *   POST   { email } (owner) → emails an invitation; 201 { team } (new) or 200 { team } (resent)
 *   DELETE { email } (owner: remove a member or cancel an invitation; a member: leave) → { team }
 * Errors: { success:false, code, error } with 400 invalid_email | team_full, 403 owner_only,
 * 404 not_member, 409 already_member | email_in_use, 429.
 */
const NO_STORE = { 'Cache-Control': 'no-store' };
const fail = (status: number, code: string, error: string) => NextResponse.json({ success: false, code, error }, { status, headers: NO_STORE });

async function readEmail(request: NextRequest): Promise<string | null> {
  const body = await request.json().catch(() => null);
  return body && typeof body.email === 'string' ? body.email : null;
}

export async function GET(request: NextRequest) {
  const resolved = await resolvePartnerRequest(request, { allowInactive: true });
  if (resolved instanceof NextResponse) return resolved;
  return NextResponse.json({ team: await teamView(resolved.partner, resolved.role) }, { headers: NO_STORE });
}

export async function POST(request: NextRequest) {
  const resolved = await resolvePartnerRequest(request, { allowInactive: true });
  if (resolved instanceof NextResponse) return resolved;
  if (resolved.role !== 'owner') return fail(403, 'owner_only', 'Only the shop owner can add people.');
  const partnerId = String(resolved.partner._id);
  const limited = await checkRateLimit(teamRateLimit, `partner-team:${partnerId}`);
  if (limited) return limited;
  const email = await readEmail(request);
  if (!email) return fail(400, 'invalid_email', 'Enter a valid email address');
  let invite;
  try {
    invite = await inviteTeamMember(partnerId, email, resolved.userId);
  } catch (error) {
    if (error instanceof TeamError) return fail(error.status, error.code, error.message);
    throw error;
  }
  // Nothing is added until the person accepts (docs/PARTNER_TEAM.md)
  const { default: User } = await import('@/models/User');
  const owner = await User.findById(resolved.userId).select('name').lean<{ name?: string } | null>().catch(() => null);
  const { sendTeamInviteEmail } = await import('@/lib/jobs/emails');
  await sendTeamInviteEmail({ to: invite.email, shop: resolved.partner.businessName, inviter: owner?.name || null, token: invite.token, expiresAt: invite.expiresAt }).catch(() => undefined);
  const { default: Partner } = await import('@/models/Partner');
  const fresh = await Partner.findById(partnerId).select('userId team').lean();
  return NextResponse.json({ team: await teamView(fresh as never, 'owner') }, { status: invite.resent ? 200 : 201, headers: NO_STORE });
}

export async function DELETE(request: NextRequest) {
  const resolved = await resolvePartnerRequest(request, { allowInactive: true });
  if (resolved instanceof NextResponse) return resolved;
  const email = (await readEmail(request))?.trim().toLowerCase();
  if (!email) return fail(400, 'invalid_email', 'Enter a valid email address');
  if (resolved.role !== 'owner') {
    // A member may only remove themselves (leave the shop)
    const { default: User } = await import('@/models/User');
    const me = await User.findById(resolved.userId).select('email').lean<{ email?: string } | null>();
    if (me?.email?.toLowerCase() !== email) return fail(403, 'owner_only', 'Only the shop owner can remove people.');
  }
  const partnerId = String(resolved.partner._id);
  try {
    await removeTeamMember(partnerId, email);
  } catch (error) {
    if (error instanceof TeamError) return fail(error.status, error.code, error.message);
    throw error;
  }
  const { default: Partner } = await import('@/models/Partner');
  const fresh = await Partner.findById(partnerId).select('userId team').lean();
  return NextResponse.json({ team: await teamView(fresh as never, resolved.role) }, { headers: NO_STORE });
}
