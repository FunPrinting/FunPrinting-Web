/**
 * In-memory stand-in for @upstash/redis used by tests (vi.mock('@upstash/redis', () => fakeUpstashModule())).
 *
 * All client instances share one map on globalThis, like several server instances talking
 * to the same Upstash database. Values are stored as strings; TTLs use Date.now(), so
 * vi.useFakeTimers / vi.setSystemTime move expiry.
 */
type Entry = { value: string; until: number | null };

declare global {
  var __fakeUpstash: Map<string, Entry> | undefined;
}

export function fakeUpstashData(): Map<string, Entry> {
  return (globalThis.__fakeUpstash ||= new Map());
}

class FakeRedis {
  private get data() {
    return fakeUpstashData();
  }
  private live(key: string): Entry | null {
    const e = this.data.get(key);
    if (!e) return null;
    if (e.until !== null && e.until <= Date.now()) {
      this.data.delete(key);
      return null;
    }
    return e;
  }
  async set(key: string, value: unknown, opts?: { ex?: number }) {
    this.data.set(key, { value: String(value), until: opts?.ex ? Date.now() + opts.ex * 1000 : null });
    return 'OK';
  }
  async get(key: string) {
    return this.live(key)?.value ?? null;
  }
  async getdel(key: string) {
    const e = this.live(key);
    this.data.delete(key);
    return e?.value ?? null;
  }
  async del(...keys: string[]) {
    let n = 0;
    for (const k of keys) {
      if (this.live(k)) n++;
      this.data.delete(k);
    }
    return n;
  }
  async incr(key: string) {
    const e = this.live(key);
    const n = (e ? parseInt(e.value, 10) || 0 : 0) + 1;
    this.data.set(key, { value: String(n), until: e ? e.until : null });
    return n;
  }
  async expire(key: string, sec: number) {
    const e = this.live(key);
    if (!e) return 0;
    e.until = Date.now() + sec * 1000;
    return 1;
  }
}

export function fakeUpstashModule() {
  return { Redis: FakeRedis };
}
