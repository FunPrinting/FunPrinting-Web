import 'server-only';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';

/**
 * Verifies a Google ID token from the apps' native "Sign in with Google" (Android Credential
 * Manager / iOS Google Sign-In). Same checks as CampusFleet's src/lib/mobile/google-id-token.ts:
 *
 * - RS256 signature against Google's public keys (JWKS from
 *   https://www.googleapis.com/oauth2/v3/certs, cached for the response's max-age; an
 *   unknown key id refetches at most once a minute),
 * - issuer accounts.google.com or https://accounts.google.com,
 * - audience equal to GOOGLE_CLIENT_ID (the web OAuth client the apps pass as
 *   serverClientId / webClientId),
 * - not expired (30 s clock tolerance),
 * - email present and email_verified true.
 */
export const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS: [string, ...string[]] = ['https://accounts.google.com', 'accounts.google.com'];
const MIN_REFETCH_MS = 60_000;

export interface GoogleClaims {
  sub: string;
  email: string;
  name: string | null;
  picture: string | null;
}

export type GoogleVerifyFailure = 'not_configured' | 'invalid' | 'wrong_audience' | 'expired' | 'email_not_verified' | 'keys_unavailable';
export type GoogleVerifyResult = { ok: true; claims: GoogleClaims } | { ok: false; reason: GoogleVerifyFailure; aud?: string };

let keyCache: { keys: Map<string, crypto.KeyObject>; until: number; fetchedAt: number } | null = null;

/** Test helper. */
export function resetGoogleKeyCache(): void {
  keyCache = null;
}

async function fetchKeys(): Promise<void> {
  const res = await fetch(GOOGLE_CERTS_URL, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`Google certs HTTP ${res.status}`);
  const body = (await res.json()) as { keys?: Array<crypto.JsonWebKey & { kid?: string; kty?: string; use?: string }> };
  const keys = new Map<string, crypto.KeyObject>();
  for (const jwk of body.keys || []) {
    if (jwk.kty !== 'RSA' || typeof jwk.kid !== 'string' || (jwk.use && jwk.use !== 'sig')) continue;
    try {
      keys.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
    } catch {
      /* skip a malformed key */
    }
  }
  if (!keys.size) throw new Error('Google certs had no usable keys');
  const maxAge = Number(/max-age=(\d+)/i.exec(res.headers.get('cache-control') || '')?.[1]);
  const ttlSec = Number.isFinite(maxAge) ? Math.min(Math.max(maxAge, 60), 86_400) : 3600;
  const now = Date.now();
  keyCache = { keys, until: now + ttlSec * 1000, fetchedAt: now };
}

async function googleKey(kid: string): Promise<crypto.KeyObject | null> {
  const now = Date.now();
  if (keyCache && keyCache.until > now) {
    const hit = keyCache.keys.get(kid);
    if (hit) return hit;
    // Google rotates keys; refetch for an unknown id, but not on every bad token
    if (now - keyCache.fetchedAt < MIN_REFETCH_MS) return null;
  }
  await fetchKeys();
  return keyCache?.keys.get(kid) ?? null;
}

export function googleAudience(env: Record<string, string | undefined> = process.env): string | null {
  const id = env.GOOGLE_CLIENT_ID?.trim();
  return id && /^[\w.-]+\.apps\.googleusercontent\.com$/.test(id) ? id : null;
}

export async function verifyGoogleIdToken(idToken: string): Promise<GoogleVerifyResult> {
  const audience = googleAudience();
  if (!audience) return { ok: false, reason: 'not_configured' };

  const decoded = jwt.decode(idToken, { complete: true });
  if (!decoded || typeof decoded === 'string' || decoded.header.alg !== 'RS256' || typeof decoded.header.kid !== 'string') {
    return { ok: false, reason: 'invalid' };
  }
  let key: crypto.KeyObject | null;
  try {
    key = await googleKey(decoded.header.kid);
  } catch {
    return { ok: false, reason: 'keys_unavailable' };
  }
  if (!key) return { ok: false, reason: 'invalid' };

  let payload: jwt.JwtPayload;
  try {
    // Signature, issuer and expiry first; the audience separately so a client mismatch (the
    // commonest setup mistake) is reported as such
    const verified = jwt.verify(idToken, key, { algorithms: ['RS256'], issuer: GOOGLE_ISSUERS, clockTolerance: 30 });
    if (typeof verified === 'string') return { ok: false, reason: 'invalid' };
    payload = verified;
  } catch (error) {
    return { ok: false, reason: error instanceof jwt.TokenExpiredError ? 'expired' : 'invalid' };
  }
  if (typeof payload.exp !== 'number') return { ok: false, reason: 'invalid' };

  const aud = (Array.isArray(payload.aud) ? payload.aud : [payload.aud]).filter((a): a is string => typeof a === 'string');
  if (!aud.includes(audience)) return { ok: false, reason: 'wrong_audience', aud: aud.join(',') };

  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const sub = typeof payload.sub === 'string' ? payload.sub : '';
  if (!email || !sub || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, reason: 'invalid' };
  if (payload.email_verified !== true && payload.email_verified !== 'true') return { ok: false, reason: 'email_not_verified' };

  return {
    ok: true,
    claims: {
      sub,
      email,
      name: typeof payload.name === 'string' && payload.name.trim() ? payload.name.trim().slice(0, 120) : null,
      picture: typeof payload.picture === 'string' && /^https:\/\//.test(payload.picture) ? payload.picture : null,
    },
  };
}
