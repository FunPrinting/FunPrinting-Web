import 'server-only';
import crypto from 'crypto';
import { authKv } from '@/lib/authKv';

/**
 * Email one-time codes (6 digits), shared by every server instance through Redis
 * (src/lib/authKv.ts; in-memory only outside production without Redis).
 *
 * - Only a hash is stored: HMAC-SHA256 keyed with OTP_PEPPER over purpose, email and code.
 *   A Redis dump alone cannot be brute-forced back to the codes without the pepper.
 * - 10 minutes, at most 5 tries per code (wrong or right), single use. Sending a new code
 *   replaces the old one and resets the tries.
 * - `purpose` separates codes: a website email-verification code cannot sign in to an app.
 */
export type OtpPurpose = 'verify' | 'app_signin';

export const OTP_TTL_SECONDS = 10 * 60;
export const MAX_OTP_ATTEMPTS = 5;
const DEV_PEPPER = 'funprinting-dev-otp-pepper-not-for-production';

export class OtpConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OtpConfigError';
  }
}

/** OTP_PEPPER (at least 32 characters) is required in production; dev and tests use a fixed one. */
export function otpPepper(): string {
  const pepper = process.env.OTP_PEPPER?.trim();
  if (pepper && pepper.length >= 32) return pepper;
  if (process.env.NODE_ENV === 'production') throw new OtpConfigError('OTP_PEPPER is not set (or shorter than 32 characters)');
  return pepper || DEV_PEPPER;
}

const normEmail = (email: string) => email.trim().toLowerCase();
const emailKey = (email: string) => crypto.createHash('sha256').update(normEmail(email)).digest('hex');
const codeKey = (purpose: OtpPurpose, email: string) => `otp:v1:${purpose}:${emailKey(email)}`;
const triesKey = (purpose: OtpPurpose, email: string) => `${codeKey(purpose, email)}:tries`;

export function hashOtp(purpose: OtpPurpose, email: string, code: string): string {
  return crypto.createHmac('sha256', otpPepper()).update(`${purpose}\n${normEmail(email)}\n${code}`).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Makes and stores a new code for this email; returns it (to be emailed, never logged). */
export async function issueOtp(email: string, purpose: OtpPurpose = 'verify'): Promise<string> {
  const code = crypto.randomInt(100000, 1000000).toString();
  const kv = authKv();
  const hash = hashOtp(purpose, email, code);
  await kv.set(triesKey(purpose, email), '0', OTP_TTL_SECONDS);
  await kv.set(codeKey(purpose, email), hash, OTP_TTL_SECONDS);
  return code;
}

export type OtpCheck =
  | { ok: true }
  | { ok: false; reason: 'not_found' | 'invalid' | 'too_many_attempts'; attemptsLeft?: number };

/**
 * Checks a code. Every check counts as a try; the 5th wrong try (or any try after it)
 * deletes the code. A right code is deleted at once, and only one concurrent caller wins.
 */
export async function verifyOtp(email: string, code: string, purpose: OtpPurpose = 'verify'): Promise<OtpCheck> {
  const kv = authKv();
  const cKey = codeKey(purpose, email);
  const tKey = triesKey(purpose, email);
  const stored = await kv.get(cKey);
  if (!stored) return { ok: false, reason: 'not_found' };
  const tries = await kv.incr(tKey, OTP_TTL_SECONDS);
  if (tries > MAX_OTP_ATTEMPTS) {
    await kv.del(cKey);
    return { ok: false, reason: 'too_many_attempts' };
  }
  const given = /^\d{6}$/.test(code) ? hashOtp(purpose, email, code) : '';
  if (!given || !safeEqualHex(given, stored)) {
    if (tries >= MAX_OTP_ATTEMPTS) {
      await kv.del(cKey);
      await kv.del(tKey);
      return { ok: false, reason: 'too_many_attempts' };
    }
    return { ok: false, reason: 'invalid', attemptsLeft: MAX_OTP_ATTEMPTS - tries };
  }
  // Single use: only the caller that deletes the key succeeds
  if ((await kv.del(cKey)) !== 1) return { ok: false, reason: 'not_found' };
  await kv.del(tKey);
  return { ok: true };
}

/** Removes every pending code of this email (account deletion). */
export async function clearOtps(email: string): Promise<void> {
  const kv = authKv();
  for (const purpose of ['verify', 'app_signin'] as OtpPurpose[]) {
    await kv.del(codeKey(purpose, email));
    await kv.del(triesKey(purpose, email));
  }
}
