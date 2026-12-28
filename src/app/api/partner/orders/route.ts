import { NextRequest, NextResponse, after } from 'next/server';
import { resolvePartnerRequest } from '@/lib/authz';
import { withRequestLogger } from '@/lib/logger';
import Order from '@/models/Order';
import { forPartner } from '@/lib/partnerOrderView';
import PrintJob, { type IPrintJob } from '@/models/PrintJob';
import Shop from '@/models/Shop';

/** At most one deadline sweep per instance per minute from this busy endpoint. */
let lastSweep = 0;

/**
 * GET /api/partner/orders?status=...
 *
 * The shop's orders, with each order's print job (status, deadlines) for the web
 * dashboard's Accept / Decline buttons.
 */
export async function GET(request: NextRequest) {
  const log = withRequestLogger(request);
  try {
    const resolved = await resolvePartnerRequest(request);
    if (resolved instanceof NextResponse) return resolved;
    const partnerId = resolved.partner._id.toString();
    const status = request.nextUrl.searchParams.get('status') || 'all';
    const query: Record<string, unknown> = { $or: [{ partnerId }, { 'deliveryOption.partnerId': partnerId }] };
    if (status !== 'all') query.status = status;

    const orders = await Order.find(query).sort({ createdAt: -1 }).lean<Array<Record<string, any>>>();
    const jobs = await PrintJob.find({ orderId: { $in: orders.map((o) => o.orderId) } })
      .select('jobId orderId status acceptBy refundBy acceptanceMode printedBy printedAt claim.printer claim.leaseUntil lastError needsAttention failureCount reprintCount')
      .lean<Array<Pick<IPrintJob, 'jobId' | 'orderId' | 'status' | 'acceptBy' | 'refundBy' | 'acceptanceMode' | 'printedBy' | 'printedAt' | 'claim' | 'lastError' | 'needsAttention' | 'failureCount' | 'reprintCount'>>>();
    const jobByOrder = new Map(jobs.map((j) => [j.orderId, j]));
    const shopIds = [...new Set(orders.map((o) => o.shopId || o.deliveryOption?.shopId).filter((id): id is string => typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id)))];
    const shopNames = new Map(
      shopIds.length ? (await Shop.find({ _id: { $in: shopIds } }).select('name').lean<Array<{ _id: unknown; name: string }>>()).map((s) => [String(s._id), s.name]) : []
    );

    const result = orders.map((o) => {
      const j = jobByOrder.get(o.orderId);
      const shopId: string | null = o.shopId || o.deliveryOption?.shopId || null;
      const view = { ...forPartner(o), shopId, shopName: (shopId && shopNames.get(shopId)) || null };
      return j
        ? {
            ...view,
            job: {
              jobId: j.jobId, status: j.status, acceptBy: j.acceptBy, refundBy: j.refundBy, acceptanceMode: j.acceptanceMode, printedBy: j.printedBy, printedAt: j.printedAt,
              printer: j.claim?.printer, leaseUntil: j.claim?.leaseUntil,
              lastError: j.lastError, needsAttention: j.needsAttention, failureCount: j.failureCount ?? 0, reprintCount: j.reprintCount ?? 0,
            },
          }
        : view;
    });

    if (Date.now() - lastSweep > 60_000) {
      lastSweep = Date.now();
      after(async () => {
        const { sweepDeadlines } = await import('@/lib/jobs/deadlines');
        await sweepDeadlines(20).catch((err) => log.warn({ err }, 'deadline sweep failed'));
      });
    }

    return NextResponse.json({ success: true, count: result.length, orders: result });
  } catch (error) {
    log.error({ err: error }, 'failed to fetch partner orders');
    return NextResponse.json({ success: false, error: 'Failed to fetch partner orders' }, { status: 500 });
  }
}
