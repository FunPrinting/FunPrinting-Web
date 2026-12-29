import { Redis } from '@upstash/redis';

/**
 * Small read-through cache for GitHub data (release lists, the OTA index, runtime files).
 *
 * Stored as { at, value }. A value younger than `freshMs` is served without calling `load`.
 * When `load` throws, the last stored value is served however old it is (stale-on-error), so a
 * GitHub outage does not stop update checks. Without a stored value the error is rethrown.
 *
 * Upstash Redis when UPSTASH_REDIS_REST_URL/TOKEN are set (shared by all serverless instances),
 * plus an in-process copy that also serves as the store when Redis is not configured or down.
 */

interface Entry<T> {
  at: number;
  value: T;
}

const PREFIX = 'mobile-releases:';
/** How long Redis keeps a value for stale-on-error. */
const KEEP_SECONDS = 7 * 24 * 3600;
const MEMORY_MAX = 200;
/** A slow Redis must not hold up update checks: give up and use the in-process copy. */
const REDIS_TIMEOUT_MS = 1500;

const memory = new Map<string, Entry<unknown>>();
let redisClient: Redis | null | undefined;

function bounded<T>(p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('redis timeout')), REDIS_TIMEOUT_MS);
    timer.unref?.();
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

function redis(): Redis | null {
  if (redisClient === undefined) {
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;
    redisClient = url && token ? new Redis({ url, token }) : null;
  }
  return redisClient;
}

async function read<T>(key: string): Promise<Entry<T> | null> {
  const local = memory.get(key) as Entry<T> | undefined;
  const r = redis();
  if (!r) return local ?? null;
  try {
    const remote = await bounded(r.get<Entry<T>>(PREFIX + key));
    if (remote && typeof remote.at === 'number' && (!local || remote.at >= local.at)) return remote;
  } catch {
    // Redis down: the in-process copy is all we have
  }
  return local ?? null;
}

async function write<T>(key: string, entry: Entry<T>): Promise<void> {
  if (memory.size >= MEMORY_MAX && !memory.has(key)) {
    const oldest = memory.keys().next().value;
    if (oldest !== undefined) memory.delete(oldest);
  }
  memory.set(key, entry);
  const r = redis();
  if (!r) return;
  try {
    await bounded(r.set(PREFIX + key, entry, { ex: KEEP_SECONDS }));
  } catch {
    // best effort
  }
}

export async function cached<T>(key: string, freshMs: number, load: () => Promise<T>, now = Date.now()): Promise<T> {
  const hit = await read<T>(key);
  if (hit && now - hit.at < freshMs) return hit.value;
  try {
    const value = await load();
    await write(key, { at: now, value });
    return value;
  } catch (err) {
    if (hit) return hit.value;
    throw err;
  }
}

/** Tests only: forget everything (memory and the lazily created Redis client). */
export function resetMobileReleaseCache(): void {
  memory.clear();
  redisClient = undefined;
}
