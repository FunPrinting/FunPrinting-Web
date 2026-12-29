import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();
let hang = false;
const never = () => new Promise<never>(() => {});

vi.mock('@upstash/redis', () => ({
  Redis: class {
    get = vi.fn(async (k: string) => (hang ? never() : store.get(k) ?? null));
    set = vi.fn(async (k: string, v: unknown) => (hang ? never() : void store.set(k, v)));
  },
}));

import { cached, resetMobileReleaseCache } from '@/lib/mobileReleases/cache';

beforeEach(() => {
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://redis.test');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 't');
  resetMobileReleaseCache();
  store.clear();
  hang = false;
});
afterEach(() => vi.useRealTimers());

describe('mobile release cache', () => {
  it('shares values through Redis between instances', async () => {
    expect(await cached('k', 60_000, async () => 'a', 1000)).toBe('a');
    resetMobileReleaseCache(); // a fresh serverless instance: empty memory, same Redis
    const load = vi.fn(async () => 'b');
    expect(await cached('k', 60_000, load, 2000)).toBe('a');
    expect(load).not.toHaveBeenCalled();
  });

  it('serves the stale value when the loader fails, and rethrows without one', async () => {
    await cached('k', 60_000, async () => 'old', 1000);
    expect(await cached('k', 60_000, async () => { throw new Error('down'); }, 1000 + 61_000)).toBe('old');
    await expect(cached('other', 60_000, async () => { throw new Error('down'); })).rejects.toThrow('down');
  });

  it('gives up on a hanging Redis after 1.5 s and still answers', async () => {
    vi.useFakeTimers();
    hang = true;
    const p = cached('k', 60_000, async () => 'fresh', 1000);
    await vi.advanceTimersByTimeAsync(3100);
    expect(await p).toBe('fresh');
  });
});
