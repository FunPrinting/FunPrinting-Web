import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withRequestLogger } from '@/lib/logger';
import { acceptJob, cancelJobByShop, claimJob, dismissAttention, rejectJob, reportJob, reprintJob, retryJob } from '@/lib/jobs/service';
import { jobErrorResponse, partnerContext, publicJob } from '@/lib/jobs/http';

export const runtime = 'nodejs';

const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('accept') }),
  z.object({ action: z.literal('reject'), reason: z.string().trim().max(200).optional() }),
  z.object({ action: z.literal('claim') }),
  z.object({
    action: z.literal('report'),
    status: z.enum(['printing', 'printed', 'failed', 'release']),
    error: z.string().trim().max(500).optional(),
    /** Printer used on this device, shown to the shop with the order */
    printer: z.string().trim().max(200).optional(),
  }),
  // Shop order control: no device id needed, so the web dashboard can use these too
  z.object({ action: z.literal('retry') }),
  z.object({ action: z.literal('reprint'), reason: z.string().trim().max(200).optional() }),
  z.object({ action: z.literal('cancel'), reason: z.string().trim().min(3).max(200) }),
  z.object({ action: z.literal('dismiss_attention') }),
]);

/**
 * POST /api/partner/v1/jobs/[jobId]
 *   { action: 'accept' }                          manual-mode shops take the order
 *   { action: 'reject', reason? }                 decline; the order moves on immediately
 *   { action: 'claim' }                           this device prints it (x-device-id)
 *   { action: 'report', status, error?, printer? } printing (heartbeat) | printed | failed | release
 *   { action: 'retry' }                           failed / stuck job back to the print queue
 *   { action: 'reprint', reason? }                printed job printed again (logged, no payout/invoice)
 *   { action: 'cancel', reason }                  cancel before printing; online payments refunded
 *   { action: 'dismiss_attention' }               clear the "needs attention" flag
 * Another shop's job is always 404.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ jobId: string }> }) {
  const ctx = await partnerContext(request);
  if (ctx instanceof NextResponse) return ctx;
  const { jobId } = await params;
  const log = withRequestLogger(request, { partnerId: ctx.partnerId, deviceId: ctx.deviceId, jobId });

  const raw = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    const error = raw?.action === 'cancel' ? 'A reason (3-200 characters) is required to cancel' : 'Invalid action';
    return NextResponse.json({ success: false, error }, { status: 400 });
  }
  const body = parsed.data;

  try {
    if (body.action === 'accept') return NextResponse.json({ success: true, job: publicJob(await acceptJob(jobId, ctx)) });
    if (body.action === 'reject') return NextResponse.json({ success: true, job: publicJob(await rejectJob(jobId, ctx, body.reason)) });
    if (body.action === 'retry') return NextResponse.json({ success: true, job: publicJob(await retryJob(jobId, ctx)) });
    if (body.action === 'reprint') {
      const job = await reprintJob(jobId, ctx, body.reason);
      log.info({ reprintCount: job.reprintCount }, 'shop reprint');
      return NextResponse.json({ success: true, job: publicJob(job) });
    }
    if (body.action === 'dismiss_attention') return NextResponse.json({ success: true, job: publicJob(await dismissAttention(jobId, ctx)) });
    if (body.action === 'cancel') {
      const { job, ...result } = await cancelJobByShop(jobId, ctx, body.reason);
      log.info({ refundPending: result.refundPending }, 'shop cancelled job');
      return NextResponse.json({ success: true, ...result, job: publicJob(job) });
    }

    if (!ctx.deviceId) return NextResponse.json({ success: false, error: 'x-device-id header is required' }, { status: 400 });
    const device = { partnerId: ctx.partnerId, deviceId: ctx.deviceId };
    if (body.action === 'claim') {
      const job = await claimJob(device, jobId);
      if (!job) return NextResponse.json({ success: false, error: 'Job is not ready to print' }, { status: 409 });
      return NextResponse.json({ success: true, job: publicJob(job) });
    }
    const job = await reportJob(jobId, device, body.status, body.error, body.printer);
    log.info({ status: body.status }, 'job report');
    return NextResponse.json({ success: true, job: publicJob(job) });
  } catch (error) {
    return jobErrorResponse(error, log);
  }
}
