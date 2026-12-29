import 'server-only';
import { Redis } from '@upstash/redis';

/**
 * Small key-value store for short-lived sign-in secrets (email codes, one-time app sign-in
 * codes, browser sign-in flows). Values are strings with a TTL.
 *
 * - Upstash Redis when UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are set, so every
 *   server instance (Vercel functions) sees the same data.
 * - Without Redis, an in-process map. Only outside production (tests, local dev): in
 *   production a missing Redis throws AuthKvUnavailableError instead of silently keeping codes
 *   in one instance's memory.
 *
 * Unlike src/lib/jobStore.ts this module does not throw at import time without Redis.
 */
export interface AuthKv {
  set(key: string, value: string, ttlSec: number): Promise<void>;
  get(key: string): Promise<string | null>;
  /** Reads and deletes in one step (single use). */
  getdel(key: string): Promise<string | null>;
  /** Number of keys deleted (0 or 1). */
  del(key: string): Promise<number>;
  /** Increments a counter; a new counter gets `ttlSec`. */
  incr(key: string, ttlSec: number): Promise<number>;
}

export class AuthKvUnavailableError extends Error {
  constructor() {
    super('UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be set for sign-in codes in production');
    this.name = 'AuthKvUnavailableError';
  }
}

function redisKv(redis: Redis): AuthKv {
  return {
    async set(key, value, ttlSec) {
      await redis.set(key, value, { ex: ttlSec });
    },
    async get(key) {
      const v = await redis.get<string>(key);
      return v == null ? null : String(v);
    },
    async getdel(key) {
      const v = await redis.getdel<string>(key);
      return v == null ? null : String(v);
    },
    async del(key) {
      return Number(await redis.del(key));
    },
    async incr(key, ttlSec) {
      const n = Number(await redis.incr(key));
      if (n === 1) await redis.expire(key, ttlSec);
      return n;
    },
  };
}

function memoryKv(): AuthKv {
  const data = new Map<string, { value: string; until: number }>();
  const live = (key: string) => {
    const e = data.get(key);
    if (!e) return null;
    if (e.until <= Date.now()) {
      data.delete(key);
      return null;
    }
    return e;
  };
  return {
    async set(key, value, ttlSec) {
      if (data.size > 50_000) data.clear();
      data.set(key, { value, until: Date.now() + ttlSec * 1000 });
    },
    async get(key) {
      return live(key)?.value ?? null;
    },
    async getdel(key) {
      const e = live(key);
      data.delete(key);
      return e?.value ?? null;
    },
    async del(key) {
      const e = live(key);
      data.delete(key);
      return e ? 1 : 0;
    },
    async incr(key, ttlSec) {
      const e = live(key);
      const n = (e ? parseInt(e.value, 10) || 0 : 0) + 1;
      data.set(key, { value: String(n), until: e ? e.until : Date.now() + ttlSec * 1000 });
      return n;
    },
  };
}

let cached: { kv: AuthKv; redis: boolean } | null = null;

/** The store. Throws AuthKvUnavailableError in production without Redis. */
export function authKv(): AuthKv {
  if (cached) return cached.kv;
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (url && token) {
    // Raw strings in and out: no JSON guessing on read
    cached = { kv: redisKv(new Redis({ url, token, automaticDeserialization: false })), redis: true };
  } else {
    if (process.env.NODE_ENV === 'production') throw new AuthKvUnavailableError();
    cached = { kv: memoryKv(), redis: false };
  }
  return cached.kv;
}

/** Test helper: the next authKv() call re-reads the environment (and drops in-memory data). */
export function resetAuthKv(): void {
  cached = null;
}
