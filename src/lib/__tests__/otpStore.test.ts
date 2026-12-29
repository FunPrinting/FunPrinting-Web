import crypto from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeUpstashData } from '../../../test/fakeUpstash';

vi.mock('@upstash/redis', async () => (await import('../../../test/fakeUpstash')).fakeUpstashModule());

type OtpModule = typeof import('@/lib/otp-store');

/** A fresh copy of the OTP and KV modules, like a second server instance. */
async function loadInstance(): Promise<OtpModule> {
  vi.resetModules();
  return import('@/lib/otp-store');
}

beforeEach(() => {
  fakeUpstashData().clear();
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://fake-upstash.test');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token');
  vi.stubEnv('OTP_PEPPER', 'p'.repeat(40));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('email OTP store (Redis)', () => {
  it('stores only an HMAC of purpose + email + code with a 10 minute expiry', async () => {
    const otp = await loadInstance();
    const code = await otp.issueOtp('Asha@Example.com', 'app_signin');
    expect(code).toMatch(/^\d{6}$/);
    const entries = [...fakeUpstashData().entries()];
    const stored = entries.find(([k]) => !k.endsWith(':tries'));
    expect(stored).toBeDefined();
    const [key, entry] = stored!;
    // neither the code nor the email appears in Redis
    expect(key).not.toContain('asha');
    expect(entry.value).not.toContain(code);
    const expected = crypto.createHmac('sha256', 'p'.repeat(40)).update(`app_signin\nasha@example.com\n${code}`).digest('hex');
    expect(entry.value).toBe(expected);
    expect(entry.until! - Date.now()).toBeGreaterThan(599_000);
    expect(entry.until! - Date.now()).toBeLessThanOrEqual(600_000);
  });

  it('a code made on one instance is accepted on another, once', async () => {
    const a = await loadInstance();
    const code = await a.issueOtp('asha@example.com', 'app_signin');
    const b = await loadInstance();
    expect(b).not.toBe(a);
    expect(await b.verifyOtp('ASHA@example.com', code, 'app_signin')).toEqual({ ok: true });
    // single use, on either instance
    expect(await a.verifyOtp('asha@example.com', code, 'app_signin')).toMatchObject({ ok: false, reason: 'not_found' });
    expect(await b.verifyOtp('asha@example.com', code, 'app_signin')).toMatchObject({ ok: false, reason: 'not_found' });
  });

  it('expires after 10 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const otp = await loadInstance();
    const code = await otp.issueOtp('asha@example.com');
    vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
    expect(await otp.verifyOtp('asha@example.com', code)).toMatchObject({ ok: false, reason: 'not_found' });
  });

  it('allows 5 tries; the 5th wrong one deletes the code (counted across instances)', async () => {
    const a = await loadInstance();
    const code = await a.issueOtp('asha@example.com');
    const wrong = code === '123456' ? '654321' : '123456';
    const b = await loadInstance();
    for (let i = 1; i <= 4; i++) {
      const inst = i % 2 ? a : b;
      expect(await inst.verifyOtp('asha@example.com', wrong)).toEqual({ ok: false, reason: 'invalid', attemptsLeft: 5 - i });
    }
    expect(await a.verifyOtp('asha@example.com', wrong)).toMatchObject({ ok: false, reason: 'too_many_attempts' });
    // the right code no longer works either
    expect(await b.verifyOtp('asha@example.com', code)).toMatchObject({ ok: false });
  });

  it('a new code replaces the old one and resets the tries', async () => {
    const otp = await loadInstance();
    const first = await otp.issueOtp('asha@example.com');
    for (let i = 0; i < 4; i++) await otp.verifyOtp('asha@example.com', '000000');
    const second = await otp.issueOtp('asha@example.com');
    if (first !== second) expect(await otp.verifyOtp('asha@example.com', first)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await otp.verifyOtp('asha@example.com', second)).toEqual({ ok: true });
  });

  it('separates purposes: a website verification code cannot sign in to an app', async () => {
    const otp = await loadInstance();
    const code = await otp.issueOtp('asha@example.com', 'verify');
    expect(await otp.verifyOtp('asha@example.com', code, 'app_signin')).toMatchObject({ ok: false, reason: 'not_found' });
    expect(await otp.verifyOtp('asha@example.com', code, 'verify')).toEqual({ ok: true });
  });

  it('only one of two concurrent right answers wins', async () => {
    const a = await loadInstance();
    const code = await a.issueOtp('asha@example.com', 'app_signin');
    const b = await loadInstance();
    const results = await Promise.all([a.verifyOtp('asha@example.com', code, 'app_signin'), b.verifyOtp('asha@example.com', code, 'app_signin')]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });
});

describe('configuration', () => {
  it('falls back to memory without Redis outside production', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
    const otp = await loadInstance();
    const code = await otp.issueOtp('asha@example.com');
    expect(fakeUpstashData().size).toBe(0);
    expect(await otp.verifyOtp('asha@example.com', code)).toEqual({ ok: true });
  });

  it('refuses to run in production without Redis or without OTP_PEPPER', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
    let otp = await loadInstance();
    await expect(otp.issueOtp('asha@example.com')).rejects.toThrow(/UPSTASH_REDIS_REST_URL/);
    vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://fake-upstash.test');
    vi.stubEnv('OTP_PEPPER', '');
    otp = await loadInstance();
    await expect(otp.issueOtp('asha@example.com')).rejects.toThrow(/OTP_PEPPER/);
  });

  it('env schema requires OTP_PEPPER in production', async () => {
    const { parseServerEnv } = await import('@/lib/env');
    const base = { MONGODB_URI: 'mongodb://x/db', NEXTAUTH_SECRET: 'x'.repeat(32), RAZORPAY_KEY_ID: 'k', RAZORPAY_KEY_SECRET: 's' };
    expect(() => parseServerEnv({ ...base, NODE_ENV: 'production' })).toThrow(/OTP_PEPPER is required in production/);
    expect(() => parseServerEnv({ ...base, NODE_ENV: 'production', OTP_PEPPER: 'short' })).toThrow(/OTP_PEPPER must be at least 32/);
    expect(parseServerEnv({ ...base, NODE_ENV: 'production', OTP_PEPPER: 'q'.repeat(32) }).OTP_PEPPER).toBe('q'.repeat(32));
    expect(parseServerEnv(base).OTP_PEPPER).toBeUndefined();
  });
});
