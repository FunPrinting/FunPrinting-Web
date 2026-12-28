import { NextRequest, NextResponse } from 'next/server';
import { withRequestLogger } from '@/lib/logger';
import { verifySchedulerRequest } from '@/lib/jobs/scheduler';
import { checkPushReceipts } from '@/lib/push/expo';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * POST /api/jobs/push-receipts — delayed message from Upstash QStash, scheduled when
 * push notifications are sent (src/lib/push/expo.ts). Fetches Expo receipts for tickets
 * at least 15 minutes old and clears tokens of uninstalled apps. Signed with the QStash
 * signing keys; repeating it is harmless.
 */
export async function POST(request: NextRequest) {
  const log = withRequestLogger(request);
  const raw = await request.text();
  const url = `${(process.env.APP_BASE_URL || request.nextUrl.origin).replace(/\/+$/, '')}/api/jobs/push-receipts`;
  if (!(await verifySchedulerRequest(request.headers.get('upstash-signature'), raw, url))) {
    log.warn('push receipts call with invalid signature');
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }
  try {
    const result = await checkPushReceipts();
    log.info(result, 'push receipts checked');
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    log.error({ err: error }, 'push receipts check failed');
    // 5xx: QStash retries
    return NextResponse.json({ error: 'Failed' }, { status: 500 });
  }
}
