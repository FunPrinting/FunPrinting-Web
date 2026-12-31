import { NextRequest, NextResponse } from 'next/server';
import { resolvePartnerRequest } from '@/lib/authz';
import { checkRateLimit, teamRateLimit } from '@/lib/ratelimit';
import { addTeamMember, removeTeamMember, TeamError, teamView } from '@/lib/partnerTeam';

/**
 * Shop team (docs/PARTNER_TEAM.md).
 *   GET    → { team: { owner:{email,name}, members:[{email,addedAt}], limit, role } }
 *   POST   { email } (owner)                       → { team }
 *   DELETE { email } (owner, or a member leaving)  → { team }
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
  try {
    await addTeamMember(partnerId, email);
  } catch (error) {
    if (error instanceof TeamError) return fail(error.status, error.code, error.message);
    throw error;
  }
  const { sendTeamInviteEmail } = await import('@/lib/jobs/emails');
  void sendTeamInviteEmail({ to: email.trim().toLowerCase(), shop: resolved.partner.businessName }).catch(() => undefined);
  const { default: Partner } = await import('@/models/Partner');
  const fresh = await Partner.findById(partnerId).select('userId team').lean();
  return NextResponse.json({ team: await teamView(fresh as never, 'owner') }, { status: 201, headers: NO_STORE });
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
