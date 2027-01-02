import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdmin } from '@/lib/authz';
import { logger } from '@/lib/logger';
import connectDB from '@/lib/mongodb';
import { counted, updateAggregate, validReviewId } from '@/lib/templates/reviews';
import TemplateReview, { type ITemplateReview } from '@/models/TemplateReview';

const body = z.object({ hidden: z.boolean() });

/**
 * PATCH /api/admin/template-reviews/[reviewId] { hidden } (admin)
 * Unhiding clears the reports (so it isn't hidden again by the same reports) and puts the
 * rating back into the template's average; hiding takes it out.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ reviewId: string }> }) {
  const admin = await requireAdmin();
  if (admin instanceof NextResponse) return admin;
  try {
    const { reviewId } = await params;
    const parsed = body.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ success: false, error: 'Send { hidden: true | false }.' }, { status: 400 });
    if (!validReviewId(reviewId)) return NextResponse.json({ success: false, error: 'Review not found' }, { status: 404 });
    await connectDB();
    const hide = parsed.data.hidden;
    const before = await TemplateReview.findOneAndUpdate(
      { _id: reviewId, hidden: hide ? { $ne: true } : true },
      hide ? { $set: { hidden: true } } : { $set: { hidden: false, reports: [] } },
      { returnDocument: 'before', timestamps: false }
    ).lean<ITemplateReview | null>();
    if (before) await updateAggregate(before.templateId, counted(before), counted({ ...before, hidden: hide }));
    else if (!(await TemplateReview.exists({ _id: reviewId }))) return NextResponse.json({ success: false, error: 'Review not found' }, { status: 404 });
    return NextResponse.json({ success: true, hidden: hide });
  } catch (err) {
    logger.error({ err }, 'admin template reviews: update failed');
    return NextResponse.json({ success: false, error: 'Failed to update the review' }, { status: 500 });
  }
}
