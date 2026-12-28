import 'server-only';
import { NextResponse } from 'next/server';
import Conversation from '@/models/Conversation';

/**
 * Spend and abuse limits for chat (Gemini is billed per call).
 *
 * - Sliding-window limits per user and per conversation use the Upstash limiter helpers
 *   (src/lib/ratelimit.ts) when Redis is configured. Without Redis (tests, local dev) an
 *   in-process sliding window is used instead; ratelimit.ts is only imported when Redis
 *   env is present, since it refuses to load without it.
 * - The hard cap on Gemini calls per conversation per day is a conditional update on the
 *   conversation (Conversation.aiUsage), so it holds even if Redis is down and under
 *   concurrent requests.
 * - Bot replies are throttled atomically with Conversation.lastBotReplyAt.
 */

export interface ChatLimit {
  name: string;
  max: number;
  windowSec: number;
}

export const CHAT_LIMITS = {
  /** Messages and order actions a user can send across all chats. */
  userMessages: { name: 'chat:user-msg', max: 30, windowSec: 60 },
  /** Messages in one conversation (both sides). */
  conversationMessages: { name: 'chat:conv-msg', max: 20, windowSec: 60 },
  /** New conversations a user can open. */
  userConversations: { name: 'chat:user-conv', max: 10, windowSec: 3600 },
  /** Gemini calls per user per day, across all their conversations. */
  userAiCalls: { name: 'chat:user-ai', max: 60, windowSec: 86_400 },
} satisfies Record<string, ChatLimit>;

/** Gemini calls one conversation may make per IST day. */
export const AI_CALLS_PER_CONVERSATION_PER_DAY = 25;
/** Minimum gap between two bot replies in one conversation. */
export const BOT_REPLY_GAP_MS = 3000;

// --- in-process sliding window ------------------------------------------------

const memory = new Map<string, number[]>();

function memoryLimit(limit: ChatLimit, key: string, now = Date.now()): { success: boolean; reset: number } {
  const k = `${limit.name}:${key}`;
  const since = now - limit.windowSec * 1000;
  const hits = (memory.get(k) ?? []).filter((t) => t > since);
  if (hits.length >= limit.max) {
    memory.set(k, hits);
    return { success: false, reset: hits[0] + limit.windowSec * 1000 };
  }
  hits.push(now);
  memory.set(k, hits);
  if (memory.size > 20_000) memory.clear();
  return { success: true, reset: now + limit.windowSec * 1000 };
}

/** Test helper. */
export function resetMemoryLimits(): void {
  memory.clear();
}

function redisConfigured(): boolean {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) && process.env.CHAT_LIMITS_IN_MEMORY !== '1';
}

type Upstash = { limit: (id: string) => Promise<{ success: boolean; reset: number }> };
const upstash = new Map<string, Upstash>();

async function upstashLimiter(limit: ChatLimit): Promise<Upstash> {
  const cached = upstash.get(limit.name);
  if (cached) return cached;
  const [{ Ratelimit }, { redis }] = await Promise.all([import('@upstash/ratelimit'), import('@/lib/jobStore')]);
  const rl = new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(limit.max, `${limit.windowSec} s`), prefix: `ratelimit:${limit.name}`, analytics: false });
  upstash.set(limit.name, rl);
  return rl;
}

const REDIS_LIMIT_TIMEOUT_MS = 1500;

/** True if allowed (and counted). Redis errors allow the request; the Mongo caps still apply. */
export async function hitLimit(limit: ChatLimit, key: string): Promise<{ success: boolean; retryAfterSec: number }> {
  let result: { success: boolean; reset: number };
  if (redisConfigured()) {
    try {
      // A slow or unreachable Redis must not hold the chat up: after 1.5 s use the in-memory window
      result = await Promise.race([
        (async () => (await upstashLimiter(limit)).limit(key))(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('redis limit timeout')), REDIS_LIMIT_TIMEOUT_MS).unref?.()),
      ]);
    } catch {
      result = memoryLimit(limit, key);
    }
  } else {
    result = memoryLimit(limit, key);
  }
  return { success: result.success, retryAfterSec: Math.max(1, Math.ceil((result.reset - Date.now()) / 1000)) };
}

export function tooManyRequests(retryAfterSec: number, message = 'You are sending messages too fast. Please wait a moment.'): NextResponse {
  return NextResponse.json({ success: false, error: message, retryAfter: retryAfterSec }, { status: 429, headers: { 'Retry-After': String(retryAfterSec) } });
}

/** Applies several limits in order; the first one exceeded gives a 429 response. */
export async function checkChatLimits(checks: Array<[ChatLimit, string]>): Promise<NextResponse | null> {
  for (const [limit, key] of checks) {
    const r = await hitLimit(limit, key);
    if (!r.success) return tooManyRequests(r.retryAfterSec);
  }
  return null;
}

// --- Mongo-backed caps --------------------------------------------------------

export function istDay(now = new Date()): string {
  return new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
}

/**
 * Claims one Gemini call for this conversation today. Atomic: concurrent calls cannot
 * go over the cap. Returns false when today's budget is used up.
 */
export async function claimAiCall(conversationId: string, now = new Date(), cap = AI_CALLS_PER_CONVERSATION_PER_DAY): Promise<boolean> {
  if (cap < 1) return false;
  const day = istDay(now);
  // Two conditional updates: count up today's budget, or start today's. If another
  // request started today's budget between the two, count up again.
  for (let attempt = 0; attempt < 2; attempt++) {
    const same = await Conversation.updateOne(
      { conversationId, 'aiUsage.day': day, 'aiUsage.count': { $lt: cap } },
      { $inc: { 'aiUsage.count': 1 } }
    );
    if (same.modifiedCount === 1) return true;
    const fresh = await Conversation.updateOne(
      { conversationId, 'aiUsage.day': { $ne: day } },
      { $set: { aiUsage: { day, count: 1 } } }
    );
    if (fresh.modifiedCount === 1) return true;
  }
  return false;
}

/**
 * Reserves the right to post a bot reply now: succeeds for one caller per
 * BOT_REPLY_GAP_MS, however many requests race (single conditional update).
 */
export async function claimBotReplySlot(conversationId: string, now = new Date(), gapMs = BOT_REPLY_GAP_MS): Promise<boolean> {
  const res = await Conversation.updateOne(
    {
      conversationId,
      $or: [{ lastBotReplyAt: { $exists: false } }, { lastBotReplyAt: null }, { lastBotReplyAt: { $lte: new Date(now.getTime() - gapMs) } }],
    },
    { $set: { lastBotReplyAt: now } }
  );
  return res.modifiedCount === 1;
}
