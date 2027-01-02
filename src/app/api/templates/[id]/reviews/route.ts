import { NextRequest, NextResponse } from 'next/server';
import type { PipelineStage } from 'mongoose';
import { logger } from '@/lib/logger';
import { distribution } from '@/lib/templates/ratings';
import { sendNewReviewEmail } from '@/lib/templates/reviewEmails';
import {
  canReply, counted, creatorEmail, fail, getActor, INELIGIBLE_MESSAGE, isCreator, later, limitWrites, loadTemplate, PAGE_SIZE, reviewBody, reviewEligibility, reviewerName, toOut, updateAggregate,
} from '@/lib/templates/reviews';
import TemplateReview, { type ITemplateReview } from '@/models/TemplateReview';

type Ctx = { params: Promise<{ id: string }> };
const SORTS = {
  recent: { createdAt: -1 },
  rating: { rating: -1, createdAt: -1 },
  // No votes yet: reviews with a creator reply, then longer ones, then newer
  helpful: { hasReply: -1, textLength: -1, createdAt: -1 },
} as const;

/**
 * GET /api/templates/[id]/reviews?cursor=&sort=recent|helpful|rating (public)
 * → { success, summary: { average, count, distribution: [{ stars, count, share }] }, reviews, nextCursor,
 *     me: { signedIn, canReview, reason, message, isCreator, canReply, review } }
 * Hidden (reported) reviews are left out, except the caller's own.
 */
export async function GET(request: NextRequest, { params }: Ctx) {
  try {
    const { id } = await params;
    const actor = await getActor(request);
    const t = await loadTemplate(id, actor);
    if (!t) return fail(404, 'Template not found');
    const sp = request.nextUrl.searchParams;
    const sort = (Object.keys(SORTS) as Array<keyof typeof SORTS>).find((s) => s === sp.get('sort')) ?? 'recent';
    const offset = Math.max(0, Number.parseInt(sp.get('cursor') ?? '', 10) || 0);
    const visible = { templateId: id, $or: [{ hidden: { $ne: true } }, ...(actor ? [{ userId: actor.id }] : [])] };
    const pipeline: PipelineStage[] = [
      { $match: visible },
      { $addFields: { hasReply: { $cond: [{ $ifNull: ['$reply.text', false] }, 1, 0] }, textLength: { $strLenCP: { $ifNull: ['$text', ''] } } } },
      { $sort: SORTS[sort] },
      { $skip: offset },
      { $limit: PAGE_SIZE + 1 },
    ];
    const [rows, dist, mine, reason] = await Promise.all([
      TemplateReview.aggregate<ITemplateReview>(pipeline),
      TemplateReview.aggregate<{ _id: number; n: number }>([{ $match: { templateId: id, hidden: { $ne: true } } }, { $group: { _id: '$rating', n: { $sum: 1 } } }]),
      actor ? TemplateReview.findOne({ templateId: id, userId: actor.id }).lean<ITemplateReview | null>() : null,
      reviewEligibility(t, actor),
    ]);
    const counts = Object.fromEntries(dist.map((d) => [d._id, d.n]));
    return NextResponse.json(
      {
        success: true,
        summary: { average: Math.round((t.ratingAvg ?? 0) * 10) / 10, count: t.ratingCount ?? 0, distribution: distribution(counts) },
        reviews: rows.slice(0, PAGE_SIZE).map((r) => toOut(r, actor)),
        nextCursor: rows.length > PAGE_SIZE ? String(offset + PAGE_SIZE) : null,
        me: {
          signedIn: Boolean(actor),
          canReview: !reason && !mine,
          reason,
          message: reason ? INELIGIBLE_MESSAGE[reason] : null,
          isCreator: isCreator(t, actor),
          canReply: canReply(t, actor),
          review: mine ? toOut(mine, actor) : null,
        },
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    logger.error({ err }, 'template reviews: list failed');
    return fail(500, 'We couldn’t load the reviews.');
  }
}

async function author(request: NextRequest, id: string) {
  const actor = await getActor(request);
  if (!actor) return fail(401, 'Please sign in.', 'auth_required');
  const limited = await limitWrites(actor);
  if (limited) return limited;
  const t = await loadTemplate(id, actor);
  if (!t) return fail(404, 'Template not found');
  return { actor, t };
}

async function parse(request: NextRequest) {
  const parsed = reviewBody.safeParse(await request.json().catch(() => null));
  return parsed.success ? parsed.data : fail(400, parsed.error.issues[0]?.message.startsWith('Reviews') ? parsed.error.issues[0].message : 'Choose 1 to 5 stars and write up to 1,000 characters.');
}

/** POST { rating 1–5, text? ≤1000 }: write your review (once; signed in, used the template, not its creator). */
export async function POST(request: NextRequest, { params }: Ctx) {
  try {
    const { id } = await params;
    const ctx = await author(request, id);
    if (ctx instanceof NextResponse) return ctx;
    const { actor, t } = ctx;
    const body = await parse(request);
    if (body instanceof NextResponse) return body;
    const reason = await reviewEligibility(t, actor);
    if (reason) return fail(403, INELIGIBLE_MESSAGE[reason], reason);
    let review: ITemplateReview;
    try {
      review = (await TemplateReview.create({ templateId: id, userId: actor.id, userEmail: actor.email, userName: reviewerName(actor.name), rating: body.rating, text: body.text })).toObject();
    } catch (err) {
      if ((err as { code?: number }).code === 11000) return fail(409, 'You’ve already reviewed this template. You can edit your review.', 'already_reviewed');
      throw err;
    }
    await updateAggregate(id, null, counted(review));
    const to = creatorEmail(t);
    if (to && to !== actor.email) later(() => sendNewReviewEmail({ to, templateId: id, templateName: t.name, reviewer: review.userName, rating: review.rating, text: review.text }));
    return NextResponse.json({ success: true, review: toOut(review, actor) }, { status: 201 });
  } catch (err) {
    logger.error({ err }, 'template reviews: create failed');
    return fail(500, 'We couldn’t save your review.');
  }
}

/** PUT { rating, text? }: edit your review. */
export async function PUT(request: NextRequest, { params }: Ctx) {
  try {
    const { id } = await params;
    const ctx = await author(request, id);
    if (ctx instanceof NextResponse) return ctx;
    const body = await parse(request);
    if (body instanceof NextResponse) return body;
    const before = await TemplateReview.findOneAndUpdate(
      { templateId: id, userId: ctx.actor.id },
      { $set: { rating: body.rating, text: body.text, editedAt: new Date() } },
      { returnDocument: 'before' }
    ).lean<ITemplateReview | null>();
    if (!before) return fail(404, 'You haven’t reviewed this template yet.');
    await updateAggregate(id, counted(before), counted({ rating: body.rating, hidden: before.hidden }));
    const review = await TemplateReview.findById(before._id).lean<ITemplateReview>();
    return NextResponse.json({ success: true, review: review ? toOut(review, ctx.actor) : null });
  } catch (err) {
    logger.error({ err }, 'template reviews: edit failed');
    return fail(500, 'We couldn’t save your review.');
  }
}

/** DELETE: delete your review. */
export async function DELETE(request: NextRequest, { params }: Ctx) {
  try {
    const { id } = await params;
    const ctx = await author(request, id);
    if (ctx instanceof NextResponse) return ctx;
    const gone = await TemplateReview.findOneAndDelete({ templateId: id, userId: ctx.actor.id }).lean<ITemplateReview | null>();
    if (!gone) return fail(404, 'You haven’t reviewed this template.');
    await updateAggregate(id, counted(gone), null);
    return NextResponse.json({ success: true });
  } catch (err) {
    logger.error({ err }, 'template reviews: delete failed');
    return fail(500, 'We couldn’t delete your review.');
  }
}
