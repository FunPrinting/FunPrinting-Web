import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/authz';
import { logger } from '@/lib/logger';
import connectDB from '@/lib/mongodb';
import TemplateReview, { type ITemplateReview } from '@/models/TemplateReview';

/**
 * GET /api/admin/template-reviews?status=hidden|reported (admin)
 * Hidden reviews (default) or any review with reports, newest first, with the reports.
 */
export async function GET(request: NextRequest) {
  const admin = await requireAdmin();
  if (admin instanceof NextResponse) return admin;
  try {
    await connectDB();
    const status = request.nextUrl.searchParams.get('status') === 'reported' ? 'reported' : 'hidden';
    const rows = await TemplateReview.find(status === 'hidden' ? { hidden: true } : { 'reports.0': { $exists: true } })
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean<ITemplateReview[]>();
    return NextResponse.json({
      success: true,
      reviews: rows.map((r) => ({
        id: String(r._id), templateId: r.templateId, userName: r.userName, userEmail: r.userEmail, rating: r.rating, text: r.text, hidden: Boolean(r.hidden),
        reply: r.reply ? { text: r.reply.text, at: r.reply.at } : null, reports: (r.reports ?? []).map((x) => ({ reason: x.reason, at: x.at })), createdAt: r.createdAt,
      })),
    });
  } catch (err) {
    logger.error({ err }, 'admin template reviews: list failed');
    return NextResponse.json({ success: false, error: 'Failed to load reviews' }, { status: 500 });
  }
}
