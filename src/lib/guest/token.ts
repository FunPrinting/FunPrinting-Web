import 'server-only';
import crypto from 'crypto';
/**
 * Guest order access tokens (the private link /orders/<id>?t=<token>).
 *
 * - 32 random bytes, base64url, returned to the browser once.
 * - Only the SHA-256 hash is stored (Order.guestAccess.tokenHash, Payment.guestTokenHash).
 * - When the guest gave an email, the token is also sealed (AES-256-GCM, key derived from
 *   NEXTAUTH_SECRET) so the receipt email sent after payment can carry the link; the
 *   sealed copy is removed once that email is sent.
 * - Tokens are never logged.
 */
export function newGuestToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}
export function hashGuestToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}
/** Constant-time check of a presented token against a stored hash. */
export function guestTokenMatches(token: unknown, storedHash: unknown): boolean {
  if (typeof token !== 'string' || typeof storedHash !== 'string') return false;
  if (token.length < 20 || token.length > 100 || !/^[A-Za-z0-9_-]+$/.test(token)) return false;
  const given = Buffer.from(hashGuestToken(token), 'hex');
  const stored = Buffer.from(storedHash, 'hex');
  return given.length === stored.length && given.length === 32 && crypto.timingSafeEqual(given, stored);
}
function sealKey(): Buffer {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error('NEXTAUTH_SECRET is not set; cannot seal guest tokens');
  return crypto.createHash('sha256').update(`funprinting:guest-token-seal:v1:${secret}`).digest();
}
export function sealGuestToken(token: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', sealKey(), iv);
  const body = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
}
export function unsealGuestToken(sealed: string | undefined | null): string | null {
  if (!sealed) return null;
  try {
    const [iv, tag, body] = sealed.split('.').map((p) => Buffer.from(p, 'base64url'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', sealKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
/** The owner email stored on guest orders: not a real mailbox, so no account ever matches it. */
export function guestOwnerEmail(phone: string, idempotencyKey: string): string {
  const h = crypto.createHash('sha256').update(`${phone}:${idempotencyKey}`).digest('hex').slice(0, 24);
  return `guest-${h}@guest.funprinting.invalid`;
}
export function isGuestOwnerEmail(email: string | null | undefined): boolean {
  return /@guest\.funprinting\.invalid$/i.test(String(email || ''));
}
/** Private link to a guest order. */
export function guestOrderPath(orderId: string, token: string): string {
  return `/orders/${encodeURIComponent(orderId)}?t=${encodeURIComponent(token)}`;
}
/** Token from a request: `x-guest-token` header (preferred, keeps it out of URLs) or `?t=`. */
export function guestTokenFrom(request: Request): string | null {
  const header = request.headers.get('x-guest-token');
  if (header) return header.trim();
  try {
    return new URL(request.url).searchParams.get('t');
  } catch {
    return null;
  }
}
