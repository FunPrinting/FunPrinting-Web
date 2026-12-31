import 'server-only';
import { z } from 'zod';
import connectDB from '@/lib/mongodb';
import Partner from '@/models/Partner';
import User from '@/models/User';
import crypto from 'node:crypto';
import { logger } from '@/lib/logger';
import PartnerInvite, { type IPartnerInvite } from '@/models/PartnerInvite';

/**
 * Shop team (docs/PARTNER_TEAM.md): the owner of a shop (Partner.userId) may invite up to
 * TEAM_LIMIT other emails. An invited person joins only when they accept, signed in with that
 * email (email code or Google, both prove the address). Members work for that shop: orders,
 * messages, prices, devices.
 * Owner only: payout account, team, shop name.
 *
 * Membership is checked on every partner request (src/lib/authz.ts) and on every token
 * refresh, so removing an email cuts that person off at once.
 */
export const TEAM_LIMIT = 5;
export type PartnerRole = 'owner' | 'member';

export const teamEmailSchema = z.string().trim().toLowerCase().max(254).email('Enter a valid email address');

export class TeamError extends Error {
  constructor(message: string, public status: number, public code: string) {
    super(message);
  }
}

type UserEmail = { email?: string; emailVerified?: boolean; provider?: string };

/** The user's email, only when it is proven (verified, or a Google account). */
export async function provenEmail(userId: string): Promise<string | null> {
  if (!/^[0-9a-fA-F]{24}$/.test(userId)) return null;
  const user = await User.findById(userId).select('email emailVerified provider').lean<UserEmail | null>();
  if (!user?.email) return null;
  if (!user.emailVerified && user.provider !== 'google') return null;
  return user.email.toLowerCase();
}

/** Owner or team member of this partner document, or null. */
export async function roleIn(partner: { userId?: string; team?: Array<{ email: string }> } | null | undefined, userId: string): Promise<PartnerRole | null> {
  if (!partner) return null;
  if (String(partner.userId) === String(userId)) return 'owner';
  if (!partner.team?.length) return null;
  const email = await provenEmail(userId);
  return email && partner.team.some((m) => m.email === email) ? 'member' : null;
}

/**
 * The shop a user works for: the one they own, else the one whose team lists their
 * proven email. `select` is passed to the queries (keep userId and team in it for roleIn).
 */
export async function findPartnerForUser<T = any>(userId: string, opts: { select?: string; lean?: boolean } = {}): Promise<{ partner: T; role: PartnerRole } | null> {
  await connectDB();
  const run = (filter: Record<string, unknown>) => {
    let q: any = Partner.findOne(filter);
    if (opts.select) q = q.select(opts.select);
    if (opts.lean) q = q.lean();
    return q as Promise<T | null>;
  };
  const owned = await run({ userId });
  if (owned) return { partner: owned, role: 'owner' };
  const email = await provenEmail(userId);
  if (!email) return null;
  const member = await run({ 'team.email': email });
  return member ? { partner: member, role: 'member' } : null;
}

export const INVITE_TTL_MS = 7 * 24 * 3600_000;
const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');

export interface TeamView {
  owner: { email: string | null; name: string | null };
  members: Array<{ email: string; addedAt: string }>;
  /** Open invitations, owner only (members get []). */
  invites: Array<{ email: string; invitedAt: string; expiresAt: string; expired: boolean }>;
  limit: number;
  role: PartnerRole;
}

export async function teamView(partner: { _id?: unknown; userId: string; team?: Array<{ email: string; addedAt: Date }> }, role: PartnerRole): Promise<TeamView> {
  await connectDB();
  const owner = await User.findById(partner.userId).select('email name').lean<{ email?: string; name?: string } | null>().catch(() => null);
  const invites =
    role === 'owner' && partner._id
      ? await PartnerInvite.find({ partnerId: String(partner._id), status: 'pending' }).sort({ sentAt: 1 }).lean<IPartnerInvite[]>()
      : [];
  const now = Date.now();
  return {
    owner: { email: owner?.email ?? null, name: owner?.name ?? null },
    members: (partner.team ?? []).map((m) => ({ email: m.email, addedAt: new Date(m.addedAt).toISOString() })),
    invites: invites.map((i) => ({ email: i.email, invitedAt: new Date(i.sentAt).toISOString(), expiresAt: new Date(i.expiresAt).toISOString(), expired: new Date(i.expiresAt).getTime() <= now })),
    limit: TEAM_LIMIT,
    role,
  };
}

/** An email may join a shop only if it doesn't own one and isn't on another shop's team. */
async function emailTiedElsewhere(email: string, partnerId: string): Promise<boolean> {
  const user = await User.findOne({ email }).select('_id').lean<{ _id: unknown } | null>();
  return Boolean(await Partner.exists({ _id: { $ne: partnerId }, $or: [{ 'team.email': email }, ...(user ? [{ userId: String(user._id) }] : [])] }));
}

/**
 * Owner invites an email (nothing is added yet). Inviting an email that already has an open
 * invitation resends it: new link, new 7 days. Returns the link token for the email.
 * The limit counts members plus open (not expired) invitations.
 */
export async function inviteTeamMember(partnerId: string, rawEmail: string, invitedBy: string): Promise<{ token: string; resent: boolean; email: string; expiresAt: Date }> {
  const parsed = teamEmailSchema.safeParse(rawEmail);
  if (!parsed.success) throw new TeamError(parsed.error.issues[0]?.message || 'Enter a valid email address', 400, 'invalid_email');
  const email = parsed.data;
  await connectDB();
  const partner = await Partner.findById(partnerId).select('userId team deletedAt').lean<{ userId: string; team?: Array<{ email: string }>; deletedAt?: Date } | null>();
  if (!partner || partner.deletedAt) throw new TeamError('Shop not found', 404, 'not_found');
  const owner = await User.findById(partner.userId).select('email').lean<{ email?: string } | null>();
  if (owner?.email?.toLowerCase() === email) throw new TeamError('That is already the owner’s email.', 400, 'invalid_email');
  if (partner.team?.some((m) => m.email === email)) throw new TeamError('This email is already on your team.', 409, 'already_member');
  if (await emailTiedElsewhere(email, partnerId)) throw new TeamError('This email already belongs to another print shop.', 409, 'email_in_use');
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
  const open = await PartnerInvite.findOne({ partnerId, email, status: 'pending' }).select('_id').lean();
  if (open) {
    await PartnerInvite.updateOne({ _id: open._id, status: 'pending' }, { $set: { tokenHash: sha256(token), sentAt: now, expiresAt, invitedBy } });
    logger.info({ partnerId }, 'team invitation resent');
    return { token, resent: true, email, expiresAt };
  }
  const pending = await PartnerInvite.countDocuments({ partnerId, status: 'pending', expiresAt: { $gt: now } });
  if ((partner.team?.length ?? 0) + pending >= TEAM_LIMIT) throw new TeamError(`A shop can have up to ${TEAM_LIMIT} people besides the owner, including open invitations.`, 400, 'team_full');
  try {
    await PartnerInvite.create({ partnerId, email, tokenHash: sha256(token), invitedBy, status: 'pending', sentAt: now, expiresAt });
  } catch (error) {
    // Two invitations at once: the other one won; send this link anyway by rotating it
    if ((error as { code?: number }).code === 11000) {
      await PartnerInvite.updateOne({ partnerId, email, status: 'pending' }, { $set: { tokenHash: sha256(token), sentAt: now, expiresAt } });
      return { token, resent: true, email, expiresAt };
    }
    throw error;
  }
  logger.info({ partnerId }, 'team invitation sent');
  return { token, resent: false, email, expiresAt };
}

/** Removes a member (and signs their devices out of this shop), or cancels an open invitation. */
export async function removeTeamMember(partnerId: string, rawEmail: string): Promise<void> {
  const email = String(rawEmail ?? '').trim().toLowerCase();
  await connectDB();
  const res = await Partner.updateOne({ _id: partnerId, 'team.email': email }, { $pull: { team: { email } } });
  if (!res.matchedCount) {
    const cancelled = await PartnerInvite.updateOne({ partnerId, email, status: 'pending' }, { $set: { status: 'cancelled', respondedAt: new Date() } });
    if (!cancelled.modifiedCount) throw new TeamError('This email is not on your team.', 404, 'not_member');
    logger.info({ partnerId }, 'team invitation cancelled');
    return;
  }
  const user = await User.findOne({ email }).select('_id').lean<{ _id: unknown } | null>();
  if (user) {
    const { default: PartnerDevice } = await import('@/models/PartnerDevice');
    const { revokeDevice } = await import('@/lib/partnerAuth/service');
    const devices = await PartnerDevice.find({ partnerId, userId: String(user._id), revokedAt: { $exists: false } }).select('deviceId').lean<Array<{ deviceId: string }>>();
    for (const d of devices) await revokeDevice(d.deviceId, 'removed from shop team');
  }
  logger.info({ partnerId }, 'team member removed');
}

// ---------------------------------------------------------------------------
// The invited person's side
// ---------------------------------------------------------------------------

export interface InviteSummary {
  id: string;
  shopName: string;
  invitedBy: string | null;
  expiresAt: string;
}

async function summarize(invites: Array<IPartnerInvite & { _id?: unknown }>): Promise<InviteSummary[]> {
  if (!invites.length) return [];
  const partners = await Partner.find({ _id: { $in: invites.map((i) => i.partnerId) }, deletedAt: { $exists: false } })
    .select('businessName userId')
    .lean<Array<{ _id: unknown; businessName: string; userId: string }>>();
  const byId = new Map(partners.map((p) => [String(p._id), p]));
  const owners = await User.find({ _id: { $in: partners.map((p) => p.userId).filter((id) => /^[0-9a-fA-F]{24}$/.test(id)) } })
    .select('name')
    .lean<Array<{ _id: unknown; name?: string }>>();
  const ownerName = new Map(owners.map((o) => [String(o._id), o.name || null]));
  return invites.flatMap((i) => {
    const p = byId.get(i.partnerId);
    if (!p) return [];
    return [{ id: String(i._id), shopName: p.businessName, invitedBy: ownerName.get(p.userId) ?? null, expiresAt: new Date(i.expiresAt).toISOString() }];
  });
}

/** Open, unexpired invitations for a proven email (sign-in answer, dashboard without a shop). */
export async function invitesForEmail(email: string | null | undefined): Promise<InviteSummary[]> {
  if (!email) return [];
  await connectDB();
  const invites = await PartnerInvite.find({ email: email.toLowerCase(), status: 'pending', expiresAt: { $gt: new Date() } }).sort({ sentAt: -1 }).limit(10).lean<Array<IPartnerInvite & { _id: unknown }>>();
  return summarize(invites);
}

const maskEmail = (email: string) => {
  const [user, domain] = email.split('@');
  return `${user.slice(0, 2)}${'•'.repeat(Math.max(1, Math.min(6, user.length - 2)))}@${domain}`;
};

/** What the invitation link page shows before sign-in. Never the full email. */
export async function previewInvite(token: string): Promise<{ shopName: string; email: string; invitedBy: string | null; expiresAt: string; status: 'pending' | 'expired' | 'closed' } | null> {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  await connectDB();
  const invite = await PartnerInvite.findOne({ tokenHash: sha256(token) }).lean<IPartnerInvite & { _id: unknown }>();
  if (!invite) return null;
  const [summary] = await summarize([{ ...invite, expiresAt: invite.expiresAt }]);
  if (!summary) return null;
  const status = invite.status !== 'pending' ? 'closed' : new Date(invite.expiresAt).getTime() <= Date.now() ? 'expired' : 'pending';
  return { shopName: summary.shopName, email: maskEmail(invite.email), invitedBy: summary.invitedBy, expiresAt: summary.expiresAt, status };
}

export type InviteRef = { id?: string; token?: string };

async function findInvite(ref: InviteRef) {
  if (ref.token) return PartnerInvite.findOne({ tokenHash: sha256(ref.token) }).lean<IPartnerInvite & { _id: unknown }>();
  if (ref.id && /^[0-9a-fA-F]{24}$/.test(ref.id)) return PartnerInvite.findById(ref.id).lean<IPartnerInvite & { _id: unknown }>();
  return null;
}

async function openInviteFor(ref: InviteRef, email: string) {
  const invite = await findInvite(ref);
  if (!invite || invite.status === 'cancelled' || invite.status === 'declined') throw new TeamError('This invitation was cancelled or no longer exists.', 404, 'invite_not_found');
  if (invite.email !== email) throw new TeamError('This invitation is for another email. Sign in with the email it was sent to.', 403, 'wrong_email');
  return invite;
}

/**
 * Accepts an invitation for the signed-in user whose proven email it was sent to. Adds the
 * email to Partner.team. Safe to repeat: accepting again after success returns the same shop.
 */
export async function acceptInvite(ref: InviteRef, user: { id: string; email: string }): Promise<{ partnerId: string }> {
  await connectDB();
  const email = user.email.toLowerCase();
  const invite = await openInviteFor(ref, email);
  const partnerId = invite.partnerId;
  if (invite.status === 'accepted') {
    const p = await Partner.exists({ _id: partnerId, 'team.email': email });
    if (p) return { partnerId };
    throw new TeamError('This invitation was cancelled or no longer exists.', 404, 'invite_not_found');
  }
  if (new Date(invite.expiresAt).getTime() <= Date.now()) throw new TeamError('This invitation has expired. Ask the owner to send a new one.', 410, 'invite_expired');
  const current = await findPartnerForUser<{ _id: unknown }>(user.id, { select: '_id', lean: true });
  if (current && String(current.partner._id) !== partnerId) throw new TeamError('This account already has a print shop or works for another one.', 409, 'already_partner');
  if (await emailTiedElsewhere(email, partnerId)) throw new TeamError('This email already belongs to another print shop.', 409, 'email_in_use');
  const partner = await Partner.findById(partnerId).select('deletedAt team').lean<{ deletedAt?: Date; team?: Array<{ email: string }> } | null>();
  if (!partner || partner.deletedAt) throw new TeamError('This shop no longer exists.', 404, 'invite_not_found');
  if (!partner.team?.some((m) => m.email === email)) {
    try {
      const res = await Partner.updateOne(
        { _id: partnerId, deletedAt: { $exists: false }, 'team.email': { $ne: email }, $expr: { $lt: [{ $size: { $ifNull: ['$team', []] } }, TEAM_LIMIT] } },
        { $push: { team: { email, addedAt: new Date() } } }
      );
      if (!res.modifiedCount) throw new TeamError(`This shop's team is full (${TEAM_LIMIT} people). Ask the owner to make room.`, 409, 'team_full');
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw new TeamError('This email already belongs to another print shop.', 409, 'email_in_use');
      throw error;
    }
  }
  await PartnerInvite.updateOne({ _id: invite._id, status: 'pending' }, { $set: { status: 'accepted', respondedAt: new Date(), acceptedBy: user.id } });
  // Other shops' open invitations for this email can't be accepted any more
  await PartnerInvite.updateMany({ email, status: 'pending', partnerId: { $ne: partnerId } }, { $set: { status: 'cancelled', respondedAt: new Date() } });
  logger.info({ partnerId }, 'team invitation accepted');
  return { partnerId };
}

export async function declineInvite(ref: InviteRef, user: { email: string }): Promise<void> {
  await connectDB();
  const invite = await openInviteFor(ref, user.email.toLowerCase());
  if (invite.status !== 'pending') return;
  await PartnerInvite.updateOne({ _id: invite._id, status: 'pending' }, { $set: { status: 'declined', respondedAt: new Date() } });
  logger.info({ partnerId: invite.partnerId }, 'team invitation declined');
}

/** When a shop or account is deleted: its open invitations go too. */
export async function cancelInvites(filter: { partnerId?: string; email?: string }): Promise<void> {
  if (!filter.partnerId && !filter.email) return;
  await connectDB();
  await PartnerInvite.updateMany({ ...filter, status: 'pending' }, { $set: { status: 'cancelled', respondedAt: new Date() } });
}
