import 'server-only';
import connectDB from '@/lib/mongodb';
import PushTicket from '@/models/PushTicket';
import { logger } from '@/lib/logger';
import { clearInvalidPushTokens, type PushAudience } from '@/lib/push/tokens';

/**
 * Expo push service client (https://docs.expo.dev/push-notifications/sending-notifications/).
 *
 * - Messages go in batches of at most 100 to /push/send, with
 *   `Authorization: Bearer $EXPO_ACCESS_TOKEN` when that env var is set (needed only if
 *   "enhanced push security" is on for the Expo project).
 * - Customer and partner tokens belong to different Expo projects; Expo refuses a request
 *   that mixes projects, so each call sends to one audience only.
 * - A ticket with DeviceNotRegistered clears the token at once. Accepted tickets are kept
 *   (PushTicket) and their receipts are fetched about 15 minutes later
 *   (POST /api/jobs/push-receipts via QStash, and the reconcile cron job as a fallback);
 *   a DeviceNotRegistered receipt clears the token too.
 * Nothing here throws: notifications are best effort.
 */
export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
export const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';
export const MAX_BATCH = 100;
const MAX_RECEIPT_IDS = 1000;
const TIMEOUT_MS = 10_000;
const RECEIPT_DELAY_MS = 15 * 60_000;
const RECEIPT_KEEP_MS = 24 * 3600_000;

/** `data` of every notification; the apps open `url` when it is tapped. */
export interface PushData {
  url: string;
  kind: string;
  orderId?: string;
  conversationId?: string;
}

export interface PushMessage {
  to: string;
  title: string;
  body: string;
  data: PushData;
  /** Android notification channel the apps create: 'orders' or 'chat'. */
  channelId: 'orders' | 'chat';
  priority?: 'default' | 'high';
}

interface ExpoTicket {
  status?: 'ok' | 'error';
  id?: string;
  message?: string;
  details?: { error?: string; expoPushToken?: string };
}

export interface SendResult {
  sent: number;
  failed: number;
  invalidTokens: string[];
}

function headers(): Record<string, string> {
  const h: Record<string, string> = {
    Accept: 'application/json',
    'Accept-Encoding': 'gzip, deflate',
    'Content-Type': 'application/json',
  };
  const token = process.env.EXPO_ACCESS_TOKEN?.trim();
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** POST with a timeout; one retry on network errors, 429 and 5xx. Null when it still fails. */
async function postJson(url: string, payload: unknown): Promise<unknown | null> {
  const body = JSON.stringify(payload);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { method: 'POST', headers: headers(), body, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const json = (await res.json().catch(() => null)) as { errors?: unknown } | null;
      if (res.ok) return json;
      const retryable = res.status === 429 || res.status >= 500;
      logger.warn({ url, status: res.status, errors: json?.errors, attempt }, 'Expo push request failed');
      if (!retryable) return null;
    } catch (err) {
      logger.warn({ err, url, attempt }, 'Expo push request error');
    }
    if (attempt === 0) await sleep(500);
  }
  return null;
}

/** Sends to one audience's tokens. Batches of ≤100; DeviceNotRegistered tokens are cleared. */
export async function sendExpoPush(audience: PushAudience, messages: PushMessage[]): Promise<SendResult> {
  const result: SendResult = { sent: 0, failed: 0, invalidTokens: [] };
  if (!messages.length) return result;
  const tickets: Array<{ ticketId: string; token: string; audience: PushAudience }> = [];
  for (let i = 0; i < messages.length; i += MAX_BATCH) {
    const chunk = messages.slice(i, i + MAX_BATCH);
    const payload = chunk.map((m) => ({
      to: m.to,
      title: m.title,
      body: m.body,
      data: m.data,
      sound: 'default',
      channelId: m.channelId,
      priority: m.priority ?? 'default',
    }));
    const json = (await postJson(EXPO_PUSH_URL, payload)) as { data?: ExpoTicket[] | ExpoTicket } | null;
    const data = json?.data;
    const list: ExpoTicket[] = Array.isArray(data) ? data : data ? [data] : [];
    if (!list.length) {
      result.failed += chunk.length;
      continue;
    }
    chunk.forEach((m, idx) => {
      const t = list[idx];
      if (t?.status === 'ok') {
        result.sent += 1;
        if (t.id) tickets.push({ ticketId: t.id, token: m.to, audience });
        return;
      }
      result.failed += 1;
      if (t?.details?.error === 'DeviceNotRegistered') result.invalidTokens.push(t.details.expoPushToken || m.to);
      else logger.warn({ audience, error: t?.details?.error, message: t?.message }, 'Expo push ticket error');
    });
  }
  if (result.invalidTokens.length) {
    await clearInvalidPushTokens(audience, result.invalidTokens).catch((err) => logger.warn({ err }, 'clearing invalid push tokens failed'));
  }
  if (tickets.length) {
    try {
      await connectDB();
      await PushTicket.insertMany(tickets, { ordered: false });
      await scheduleReceiptCheck();
    } catch (err) {
      logger.warn({ err }, 'saving push tickets failed');
    }
  }
  return result;
}

/**
 * One delayed receipt check per 15-minute window, timed so every ticket of the window is
 * at least 15 minutes old when it runs.
 */
async function scheduleReceiptCheck(now = Date.now()): Promise<void> {
  const bucket = Math.floor(now / RECEIPT_DELAY_MS);
  const runAt = (bucket + 2) * RECEIPT_DELAY_MS + 30_000;
  const { scheduleCall } = await import('@/lib/jobs/scheduler');
  await scheduleCall('/api/jobs/push-receipts', {}, (runAt - now) / 1000, `push-receipts-${bucket}`);
}

interface ExpoReceipt {
  status?: 'ok' | 'error';
  message?: string;
  details?: { error?: string };
}

/**
 * Fetches receipts for tickets at least 15 minutes old. DeviceNotRegistered clears the
 * token; checked tickets are deleted; tickets without a receipt yet are kept up to 24 h.
 */
export async function checkPushReceipts(opts: { limit?: number; now?: Date } = {}): Promise<{ checked: number; invalid: number; pending: number }> {
  await connectDB();
  const now = opts.now ?? new Date();
  const rows = await PushTicket.find({ createdAt: { $lte: new Date(now.getTime() - RECEIPT_DELAY_MS) } })
    .sort({ createdAt: 1 })
    .limit(Math.min(opts.limit ?? 1000, 5000))
    .lean();
  const report = { checked: 0, invalid: 0, pending: 0 };
  for (let i = 0; i < rows.length; i += MAX_RECEIPT_IDS) {
    const chunk = rows.slice(i, i + MAX_RECEIPT_IDS);
    const json = (await postJson(EXPO_RECEIPTS_URL, { ids: chunk.map((r) => r.ticketId) })) as { data?: Record<string, ExpoReceipt> } | null;
    if (!json?.data) {
      report.pending += chunk.length;
      continue;
    }
    const done: string[] = [];
    const invalid: Record<PushAudience, string[]> = { customer: [], partner: [] };
    for (const row of chunk) {
      const receipt = json.data[row.ticketId];
      if (!receipt) {
        // Not ready yet, or Expo no longer has it
        if (now.getTime() - new Date(row.createdAt).getTime() > RECEIPT_KEEP_MS) done.push(row.ticketId);
        else report.pending += 1;
        continue;
      }
      done.push(row.ticketId);
      report.checked += 1;
      if (receipt.status === 'error') {
        if (receipt.details?.error === 'DeviceNotRegistered') invalid[row.audience].push(row.token);
        else logger.warn({ error: receipt.details?.error, message: receipt.message }, 'Expo push receipt error');
      }
    }
    for (const audience of ['customer', 'partner'] as const) {
      if (invalid[audience].length) report.invalid += await clearInvalidPushTokens(audience, invalid[audience]);
    }
    if (done.length) await PushTicket.deleteMany({ ticketId: { $in: done } });
  }
  return report;
}
