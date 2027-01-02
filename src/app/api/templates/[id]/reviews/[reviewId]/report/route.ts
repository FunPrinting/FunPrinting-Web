import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { counted, fail, getActor, limitWrites, loadTemplate, REPORTS_TO_HIDE, reportBody, updateAggregate, validReviewId } from '@/lib/templates/reviews';
import TemplateReview, { type ITemplateReview } from '@/models/TemplateReview';

type Ctx = { params: Promise<{ id: string; reviewId: string }> };

/**
 * POST { reason? ≤200 }: report a review (signed in, once per user, not your own).
 * At 3 reports it is hidden (and leaves the rating) until an admin unhides it
 * (PATCH /api/admin/template-reviews/[reviewId]). → { success, hidden }
 */
export async function POST(request: NextRequest, { params }: Ctx) {
  try {
    const { id, reviewId } = await params;
    const actor = await getActor(request);
    if (!actor) return fail(401, 'Please sign in to report a review.', 'auth_required');
    const limited = await limitWrites(actor);
    if (limited) return limited;
    if (!validReviewId(reviewId) || !(await loadTemplate(id, actor))) return fail(404, 'Review not found');
    const parsed = reportBody.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) return fail(400, 'Keep the reason under 200 characters.');
    const review = await TemplateReview.findOne({ _id: reviewId, templateId: id }).select('userId').lean<Pick<ITemplateReview, 'userId'> | null>();
    if (!review) return fail(404, 'Review not found');
    if (review.userId === actor.id) return fail(400, 'You can’t report your own review.');
    await TemplateReview.updateOne(
      { _id: reviewId, 'reports.userId': { $ne: actor.id } },
      { $push: { reports: { userId: actor.id, reason: parsed.data.reason, at: new Date() } } },
      { timestamps: false }
    );
    // Hide once, atomically, when the threshold is reached
    const hidden = await TemplateReview.findOneAndUpdate(
      { _id: reviewId, hidden: { $ne: true }, [`reports.${REPORTS_TO_HIDE - 1}`]: { $exists: true } },
      { $set: { hidden: true } },
      { returnDocument: 'before', timestamps: false }
    ).lean<ITemplateReview | null>();
    if (hidden) await updateAggregate(id, counted(hidden), counted({ ...hidden, hidden: true }));
    const now = await TemplateReview.findById(reviewId).select('hidden').lean<{ hidden?: boolean } | null>();
    return NextResponse.json({ success: true, hidden: Boolean(now?.hidden) });
  } catch (err) {
    logger.error({ err }, 'template reviews: report failed');
    return fail(500, 'We couldn’t send the report.');
  }
}
