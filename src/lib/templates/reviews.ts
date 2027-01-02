import 'server-only';
import { after, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { z } from 'zod';
import { getCustomerUser, isAdminSession } from '@/lib/authz';
import { logger } from '@/lib/logger';
import connectDB from '@/lib/mongodb';
import { checkRateLimit, reviewWriteRateLimit } from '@/lib/ratelimit';
import { canUseTemplate, isTemplateCreator, TEMPLATE_OWNER_FIELDS, type TemplateOwnerFields } from '@/lib/templateAuth';
import DynamicTemplate from '@/models/DynamicTemplate';
import type { ITemplateReview } from '@/models/TemplateReview';
import User from '@/models/User';
import { plainText, ratingDelta, ratingUpdatePipeline, reviewerName, type RatingState } from './ratings';
import { hasUsedTemplate } from './uses';

/** Reports that hide a review until an admin looks at it. */
export const REPORTS_TO_HIDE = 3;
export const PAGE_SIZE = 10;

export const reviewBody = z.object({
  rating: z.number().int().min(1).max(5),
  text: z.string().max(5000).optional().default('').transform(plainText).pipe(z.string().max(1000, 'Reviews can be up to 1,000 characters.')),
});
export const replyBody = z.object({
  text: z.string().max(5000).transform(plainText).pipe(z.string().min(1, 'Write a reply.').max(1000, 'Replies can be up to 1,000 characters.')),
});
export const reportBody = z.object({ reason: z.string().max(1000).optional().default('').transform(plainText).pipe(z.string().max(200)) });

export interface Actor {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
}

export interface TemplateMeta extends TemplateOwnerFields {
  id: string;
  name: string;
  ratingAvg?: number;
  ratingCount?: number;
}

export const fail = (status: number, error: string, code?: string) => NextResponse.json({ success: false, error, ...(code ? { code } : {}) }, { status });

/** The signed-in caller with their User _id, or null. */
export async function getActor(request: Request): Promise<Actor | null> {
  const session = await getCustomerUser(request);
  if (!session?.email) return null;
  await connectDB();
  const user = await User.findOne({ email: session.email.toLowerCase() }).select('name email').lean<{ _id: unknown; name?: string; email: string } | null>();
  if (!user) return null;
  return { id: String(user._id), email: user.email.toLowerCase(), name: user.name || session.name || '', isAdmin: isAdminSession(session) };
}

/** The template when the caller may see it (public, theirs, or admin); else null (answer 404). */
export async function loadTemplate(templateId: string, actor: Actor | null): Promise<TemplateMeta | null> {
  await connectDB();
  const t = await DynamicTemplate.findOne({ id: templateId }).select(`id name ratingAvg ratingCount ${TEMPLATE_OWNER_FIELDS}`).lean<TemplateMeta | null>();
  if (!t || !canUseTemplate(t, actor, Boolean(actor?.isAdmin))) return null;
  return t;
}

export const isCreator = (t: TemplateMeta, actor: Actor | null) => Boolean(actor && isTemplateCreator(t, actor));
export const canReply = (t: TemplateMeta, actor: Actor | null) => Boolean(actor && (actor.isAdmin || isCreator(t, actor)));

export type Ineligible = 'signin' | 'creator' | 'not_used';

/** Who may review: signed in, not the creator, and made a document from it or bought it. */
export async function reviewEligibility(t: TemplateMeta, actor: Actor | null): Promise<Ineligible | null> {
  if (!actor) return 'signin';
  if (isCreator(t, actor)) return 'creator';
  return (await hasUsedTemplate(t.id, actor)) ? null : 'not_used';
}

export const INELIGIBLE_MESSAGE: Record<Ineligible, string> = {
  signin: 'Sign in to review this template.',
  creator: 'You can’t review your own template.',
  not_used: 'Use this template to review it.',
};

/** Applies a change of one review to the template's rating aggregates (one atomic update). */
export async function updateAggregate(templateId: string, before: RatingState | null, after: RatingState | null): Promise<void> {
  const delta = ratingDelta(before, after);
  if (!delta.sum && !delta.count) return;
  await DynamicTemplate.updateOne({ id: templateId }, ratingUpdatePipeline(delta), { updatePipeline: true });
}

export const counted = (r: Pick<ITemplateReview, 'rating' | 'hidden'>): RatingState => ({ rating: r.rating, counted: !r.hidden });

/** Rate limit for review writes, per user. */
export const limitWrites = (actor: Actor) => checkRateLimit(reviewWriteRateLimit, `user:${actor.id}`);

export interface ReviewOut {
  id: string;
  userName: string;
  rating: number;
  text: string;
  createdAt: Date;
  updatedAt: Date;
  edited: boolean;
  reply: { text: string; at: Date; edited: boolean } | null;
  isMine: boolean;
  hidden: boolean;
  reportedByMe: boolean;
}

/** What the browser gets: no emails, user ids or who reported. */
export function toOut(r: ITemplateReview, actor: Actor | null): ReviewOut {
  return {
    id: String(r._id),
    userName: r.userName,
    rating: r.rating,
    text: r.text,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    edited: Boolean(r.editedAt),
    reply: r.reply ? { text: r.reply.text, at: r.reply.at, edited: Boolean(r.reply.editedAt) } : null,
    isMine: Boolean(actor && r.userId === actor.id),
    hidden: Boolean(r.hidden),
    reportedByMe: Boolean(actor && r.reports?.some((x) => x.userId === actor.id)),
  };
}

export const validReviewId = (id: string) => mongoose.isValidObjectId(id);

/** Runs `task` after the response is sent (falls back to fire-and-forget outside a request). */
export function later(task: () => Promise<unknown>): void {
  const safe = () => task().catch((err) => logger.error({ err }, 'review background task failed'));
  try {
    after(safe);
  } catch {
    void safe();
  }
}

/** The creator's email, for "new review" emails. */
export function creatorEmail(t: TemplateMeta): string | null {
  const e = [t.createdByEmail, t.createdBy].find((x) => typeof x === 'string' && x.includes('@'));
  return e ? e.toLowerCase() : null;
}

export { reviewerName };
