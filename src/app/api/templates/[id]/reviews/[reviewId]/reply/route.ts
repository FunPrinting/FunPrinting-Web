import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { sendReviewReplyEmail } from '@/lib/templates/reviewEmails';
import { canReply, fail, getActor, later, limitWrites, loadTemplate, replyBody, toOut, validReviewId } from '@/lib/templates/reviews';
import TemplateReview, { type ITemplateReview } from '@/models/TemplateReview';

type Ctx = { params: Promise<{ id: string; reviewId: string }> };

/** The template's creator (or an admin), signed in and within the write limit. */
async function replier(request: NextRequest, ctx: Ctx) {
  const { id, reviewId } = await ctx.params;
  const actor = await getActor(request);
  if (!actor) return fail(401, 'Please sign in.', 'auth_required');
  const limited = await limitWrites(actor);
  if (limited) return limited;
  const t = await loadTemplate(id, actor);
  if (!t || !validReviewId(reviewId)) return fail(404, 'Review not found');
  if (!canReply(t, actor)) return fail(403, 'Only the template’s creator can reply.');
  return { actor, t, id, reviewId };
}

const text = async (request: NextRequest) => {
  const parsed = replyBody.safeParse(await request.json().catch(() => null));
  return parsed.success ? parsed.data.text : fail(400, parsed.error.issues[0]?.message || 'Write a reply of up to 1,000 characters.');
};

/** POST { text ≤1000 }: reply to a review (once). The reviewer gets an email. */
export async function POST(request: NextRequest, ctx: Ctx) {
  try {
    const c = await replier(request, ctx);
    if (c instanceof NextResponse) return c;
    const reply = await text(request);
    if (reply instanceof NextResponse) return reply;
    const review = await TemplateReview.findOneAndUpdate(
      { _id: c.reviewId, templateId: c.id, reply: { $exists: false } },
      { $set: { reply: { text: reply, at: new Date(), byUserId: c.actor.id } } },
      { returnDocument: 'after', timestamps: false }
    ).lean<ITemplateReview | null>();
    if (!review) {
      const exists = await TemplateReview.exists({ _id: c.reviewId, templateId: c.id });
      return exists ? fail(409, 'This review already has a reply. You can edit it.', 'already_replied') : fail(404, 'Review not found');
    }
    if (review.userEmail) later(() => sendReviewReplyEmail({ to: review.userEmail!, templateId: c.id, templateName: c.t.name, reply }));
    return NextResponse.json({ success: true, review: toOut(review, c.actor) }, { status: 201 });
  } catch (err) {
    logger.error({ err }, 'template reviews: reply failed');
    return fail(500, 'We couldn’t save your reply.');
  }
}

/** PUT { text }: edit the reply. */
export async function PUT(request: NextRequest, ctx: Ctx) {
  try {
    const c = await replier(request, ctx);
    if (c instanceof NextResponse) return c;
    const reply = await text(request);
    if (reply instanceof NextResponse) return reply;
    const review = await TemplateReview.findOneAndUpdate(
      { _id: c.reviewId, templateId: c.id, reply: { $exists: true } },
      { $set: { 'reply.text': reply, 'reply.editedAt': new Date() } },
      { returnDocument: 'after', timestamps: false }
    ).lean<ITemplateReview | null>();
    if (!review) return fail(404, 'There is no reply to edit.');
    return NextResponse.json({ success: true, review: toOut(review, c.actor) });
  } catch (err) {
    logger.error({ err }, 'template reviews: edit reply failed');
    return fail(500, 'We couldn’t save your reply.');
  }
}

/** DELETE: remove the reply. */
export async function DELETE(request: NextRequest, ctx: Ctx) {
  try {
    const c = await replier(request, ctx);
    if (c instanceof NextResponse) return c;
    const review = await TemplateReview.findOneAndUpdate(
      { _id: c.reviewId, templateId: c.id, reply: { $exists: true } },
      { $unset: { reply: 1 } },
      { returnDocument: 'after', timestamps: false }
    ).lean<ITemplateReview | null>();
    if (!review) return fail(404, 'There is no reply to delete.');
    return NextResponse.json({ success: true, review: toOut(review, c.actor) });
  } catch (err) {
    logger.error({ err }, 'template reviews: delete reply failed');
    return fail(500, 'We couldn’t delete your reply.');
  }
}
