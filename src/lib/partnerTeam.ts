import 'server-only';
import { z } from 'zod';
import connectDB from '@/lib/mongodb';
import Partner from '@/models/Partner';
import User from '@/models/User';
import { logger } from '@/lib/logger';

/**
 * Shop team (docs/PARTNER_TEAM.md): the owner of a shop (Partner.userId) may add up to
 * TEAM_LIMIT other emails. Anyone who signs in with one of them (email code or Google, both
 * prove the address) works for that shop: orders, messages, prices, devices.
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
async function provenEmail(userId: string): Promise<string | null> {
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

export interface TeamView {
  owner: { email: string | null; name: string | null };
  members: Array<{ email: string; addedAt: string }>;
  limit: number;
  role: PartnerRole;
}

export async function teamView(partner: { userId: string; team?: Array<{ email: string; addedAt: Date }> }, role: PartnerRole): Promise<TeamView> {
  await connectDB();
  const owner = await User.findById(partner.userId).select('email name').lean<{ email?: string; name?: string } | null>().catch(() => null);
  return {
    owner: { email: owner?.email ?? null, name: owner?.name ?? null },
    members: (partner.team ?? []).map((m) => ({ email: m.email, addedAt: new Date(m.addedAt).toISOString() })),
    limit: TEAM_LIMIT,
    role,
  };
}

/** Owner adds an email. Rejects the owner's own email, duplicates, and emails tied to another shop. */
export async function addTeamMember(partnerId: string, rawEmail: string): Promise<void> {
  const parsed = teamEmailSchema.safeParse(rawEmail);
  if (!parsed.success) throw new TeamError(parsed.error.issues[0]?.message || 'Enter a valid email address', 400, 'invalid_email');
  const email = parsed.data;
  await connectDB();
  const partner = await Partner.findById(partnerId).select('userId team').lean<{ userId: string; team?: Array<{ email: string }> } | null>();
  if (!partner) throw new TeamError('Shop not found', 404, 'not_found');
  const owner = await User.findById(partner.userId).select('email').lean<{ email?: string } | null>();
  if (owner?.email?.toLowerCase() === email) throw new TeamError('That is already the owner’s email.', 400, 'invalid_email');
  if (partner.team?.some((m) => m.email === email)) throw new TeamError('This email is already on your team.', 409, 'already_member');
  if ((partner.team?.length ?? 0) >= TEAM_LIMIT) throw new TeamError(`A shop can have up to ${TEAM_LIMIT} extra emails.`, 400, 'team_full');
  // One shop per account: the email must not own a shop or be on another shop's team
  const user = await User.findOne({ email }).select('_id').lean<{ _id: unknown } | null>();
  const elsewhere = await Partner.exists({ _id: { $ne: partnerId }, $or: [{ 'team.email': email }, ...(user ? [{ userId: String(user._id) }] : [])] });
  if (elsewhere) throw new TeamError('This email already belongs to another print shop.', 409, 'email_in_use');
  try {
    const res = await Partner.updateOne(
      { _id: partnerId, 'team.email': { $ne: email }, $expr: { $lt: [{ $size: { $ifNull: ['$team', []] } }, TEAM_LIMIT] } },
      { $push: { team: { email, addedAt: new Date() } } }
    );
    if (!res.modifiedCount) throw new TeamError('This email is already on your team.', 409, 'already_member');
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new TeamError('This email already belongs to another print shop.', 409, 'email_in_use');
    throw error;
  }
  logger.info({ partnerId }, 'team member added');
}

/** Removes an email and signs that person's devices out of this shop. */
export async function removeTeamMember(partnerId: string, rawEmail: string): Promise<void> {
  const email = String(rawEmail ?? '').trim().toLowerCase();
  await connectDB();
  const res = await Partner.updateOne({ _id: partnerId }, { $pull: { team: { email } } });
  if (!res.modifiedCount) throw new TeamError('This email is not on your team.', 404, 'not_member');
  const user = await User.findOne({ email }).select('_id').lean<{ _id: unknown } | null>();
  if (user) {
    const { default: PartnerDevice } = await import('@/models/PartnerDevice');
    const { revokeDevice } = await import('@/lib/partnerAuth/service');
    const devices = await PartnerDevice.find({ partnerId, userId: String(user._id), revokedAt: { $exists: false } }).select('deviceId').lean<Array<{ deviceId: string }>>();
    for (const d of devices) await revokeDevice(d.deviceId, 'removed from shop team');
  }
  logger.info({ partnerId }, 'team member removed');
}
