import { NextRequest, NextResponse } from 'next/server';
import { requireCronSecret } from '@/lib/cronAuth';
import { reconcilePayments } from '@/lib/payments/reconcile';
import { checkPushReceipts } from '@/lib/push/expo';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * GET /api/cron/reconcile-payments (Vercel Cron, Authorization: Bearer $CRON_SECRET)
 *
 * Safety net behind the webhook: settles links the webhook missed, retries
 * unfinished fulfilment and cancels orders left unpaid for 24 hours. Also checks Expo
 * push receipts (clears tokens of uninstalled apps).
 */
export async function GET(request: NextRequest) {
  const denied = requireCronSecret(request);
  if (denied) return denied;
  const report = await reconcilePayments();
  // Push receipts the QStash message missed (src/lib/push/expo.ts); never fails the cron
  const pushReceipts = await checkPushReceipts().catch(() => null);
  return NextResponse.json({ success: true, report, pushReceipts });
}
