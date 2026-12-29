import 'server-only';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';
import CustomerDevice, { type CustomerPlatform, type ICustomerDevice } from '@/models/CustomerDevice';
import CustomerAuthCode from '@/models/CustomerAuthCode';
import { logger } from '@/lib/logger';
import { isValidCodeChallenge } from '@/lib/customerAuth/redirect';

/**
 * Customer app sign-in. Same design as the partner apps (src/lib/partnerAuth/service.ts),
 * with its own secret, token type, audience and collections so neither app's tokens or
 * codes work for the other.
 *
 * 1. The app makes a random `code_verifier` and opens
 *    /customer/app-auth?code_challenge=<S256>&code_challenge_method=S256&state=<random>&redirect_uri=funprinting://callback
 * 2. The signed-in customer confirms; the page gets a one-time code (60 s) from
 *    POST /api/customer/device-auth/code and opens funprinting://callback?code=...&state=...
 * 3. The app POSTs code + code_verifier to /api/customer/device-auth/token and gets a
 *    15-minute access token and a 30-day refresh token for this device.
 * 4. /api/customer/device-auth/refresh rotates the refresh token. A previous token
 *    presented again after a 60 s grace window revokes the device.
 *
 * Access tokens are HS256 JWTs signed with CUSTOMER_JWT_SECRET:
 *   { sub: User._id, did: deviceId, email, name, typ: 'customer_access', aud: 'funprinting-customer-app' }
 */

export const CUSTOMER_ACCESS_TYP = 'customer_access';
export const CUSTOMER_AUDIENCE = 'funprinting-customer-app';
export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_MS = 30 * 24 * 3600_000;
const CODE_TTL_MS = 60_000;
/** A retry of a refresh that already succeeded (lost response) is not treated as theft. */
const REFRESH_REUSE_GRACE_MS = 60_000;
/** How long a "device is not revoked" answer is reused by this server instance. */
const DEVICE_CACHE_MS = 30_000;

export class CustomerAuthError extends Error {
  constructor(message: string, public readonly status = 400, public readonly code = 'invalid_request') {
    super(message);
    this.name = 'CustomerAuthError';
  }
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

/**
 * The signing secret. Missing, short, or equal to another secret (partner tokens,
 * NextAuth) is a server error: customer tokens must never be signed or accepted with a
 * key another kind of token uses.
 */
export function customerJwtSecret(): string {
  const secret = process.env.CUSTOMER_JWT_SECRET?.trim();
  if (!secret || secret.length < 32) {
    logger.error('CUSTOMER_JWT_SECRET is not set (or shorter than 32 characters); customer app sign-in is disabled');
    throw new CustomerAuthError('Customer app sign-in is not configured on the server', 500, 'server_error');
  }
  if (secret === process.env.PARTNER_JWT_SECRET?.trim() || secret === process.env.NEXTAUTH_SECRET?.trim()) {
    logger.error('CUSTOMER_JWT_SECRET must differ from PARTNER_JWT_SECRET and NEXTAUTH_SECRET; customer app sign-in is disabled');
    throw new CustomerAuthError('Customer app sign-in is not configured on the server', 500, 'server_error');
  }
  return secret;
}

/** PKCE S256: base64url(SHA-256(verifier)) without padding. */
export function challengeFor(verifier: string): string {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function normalisePlatform(p: unknown): CustomerPlatform {
  const v = typeof p === 'string' ? p.trim().toLowerCase() : '';
  return v === 'ios' || v === 'android' || v === 'desktop' ? v : 'other';
}

/** Step 2: called by the signed-in browser. Returns the raw one-time code. */
export async function issueCustomerAuthCode(opts: {
  userId: string;
  challenge: string;
  redirectUri: string;
  deviceName?: string;
  platform?: string;
}): Promise<string> {
  if (!isValidCodeChallenge(opts.challenge)) throw new CustomerAuthError('Invalid code_challenge');
  // Fail here, not after the app returns, when the server cannot sign tokens
  customerJwtSecret();
  await connectDB();
  const code = randomToken(24);
  await CustomerAuthCode.create({
    codeHash: sha256(code),
    challenge: opts.challenge,
    userId: opts.userId,
    redirectUri: opts.redirectUri,
    deviceName: opts.deviceName?.slice(0, 100),
    platform: opts.platform ? normalisePlatform(opts.platform) : undefined,
    expiresAt: new Date(Date.now() + CODE_TTL_MS),
  });
  return code;
}

export interface CustomerTokenPair {
  accessToken: string;
  expiresIn: number; // seconds
  refreshToken: string;
  refreshTokenExpiresAt: string;
  deviceId: string;
  user: { id: string; email: string; name: string };
}

interface UserRow {
  _id: unknown;
  email: string;
  name?: string;
}

async function loadUser(userId: string): Promise<UserRow | null> {
  if (!/^[0-9a-fA-F]{24}$/.test(userId)) return null;
  return User.findById(userId).select('_id email name').lean<UserRow | null>();
}

function signAccess(deviceId: string, user: UserRow): string {
  return jwt.sign(
    { sub: String(user._id), did: deviceId, email: user.email.toLowerCase(), name: user.name || '', typ: CUSTOMER_ACCESS_TYP },
    customerJwtSecret(),
    { algorithm: 'HS256', expiresIn: ACCESS_TTL_SECONDS, audience: CUSTOMER_AUDIENCE }
  );
}

function pairFor(device: Pick<ICustomerDevice, 'deviceId' | 'refreshExpiresAt'>, user: UserRow, refreshToken: string): CustomerTokenPair {
  return {
    accessToken: signAccess(device.deviceId, user),
    expiresIn: ACCESS_TTL_SECONDS,
    refreshToken,
    refreshTokenExpiresAt: new Date(device.refreshExpiresAt).toISOString(),
    deviceId: device.deviceId,
    user: { id: String(user._id), email: user.email.toLowerCase(), name: user.name || '' },
  };
}

/** Step 3: exchange the code for tokens and register the device. */
export async function exchangeCustomerCode(opts: {
  code: string;
  verifier: string;
  deviceName?: string;
  platform?: string;
  appVersion?: string;
  ip?: string;
}): Promise<CustomerTokenPair> {
  if (typeof opts.verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(opts.verifier)) throw new CustomerAuthError('Invalid code_verifier');
  if (typeof opts.code !== 'string' || opts.code.length < 10 || opts.code.length > 100) {
    throw new CustomerAuthError('This sign-in code is invalid or has expired. Please sign in again.', 400, 'invalid_grant');
  }
  customerJwtSecret();
  await connectDB();
  // Single use: the update succeeds once, even with a wrong verifier
  const record = await CustomerAuthCode.findOneAndUpdate(
    { codeHash: sha256(opts.code), usedAt: { $exists: false }, expiresAt: { $gt: new Date() } },
    { $set: { usedAt: new Date() } },
    { returnDocument: 'after' }
  ).lean();
  if (!record) throw new CustomerAuthError('This sign-in code is invalid or has expired. Please sign in again.', 400, 'invalid_grant');
  if (!safeEqual(record.challenge, challengeFor(opts.verifier))) {
    throw new CustomerAuthError('Sign-in verification failed. Please sign in again.', 400, 'invalid_grant');
  }
  return issueCustomerSession({
    userId: record.userId,
    deviceName: opts.deviceName || record.deviceName,
    platform: opts.platform || record.platform,
    appVersion: opts.appVersion,
    ip: opts.ip,
    invalidUserStatus: 400,
  });
}

/**
 * Registers a new signed-in app installation (CustomerDevice) for this user and returns its
 * tokens. Used by the PKCE exchange above and by the app sign-in endpoints
 * (email code, Google; src/lib/appSignIn).
 */
export async function issueCustomerSession(opts: {
  userId: string;
  deviceName?: string;
  platform?: string;
  appVersion?: string;
  ip?: string;
  /** Status for "this account no longer exists" (default 401). */
  invalidUserStatus?: number;
}): Promise<CustomerTokenPair> {
  customerJwtSecret();
  await connectDB();
  const user = await loadUser(opts.userId);
  if (!user) throw new CustomerAuthError('This account no longer exists. Please sign in again.', opts.invalidUserStatus ?? 401, 'invalid_grant');

  const refreshToken = randomToken();
  const now = new Date();
  const platform = normalisePlatform(opts.platform);
  const device = await CustomerDevice.create({
    deviceId: `cdev_${randomToken(12)}`,
    userId: String(user._id),
    name: (opts.deviceName || (platform === 'desktop' ? 'FunPrinting desktop' : 'FunPrinting app')).slice(0, 100),
    platform,
    appVersion: opts.appVersion?.slice(0, 40),
    refreshTokenHash: sha256(refreshToken),
    refreshExpiresAt: new Date(now.getTime() + REFRESH_TTL_MS),
    lastSeenAt: now,
    lastIp: opts.ip,
  });
  logger.info({ userId: device.userId, deviceId: device.deviceId, platform: device.platform }, 'customer app signed in');
  return pairFor(device, user, refreshToken);
}

/** Step 4: rotate the refresh token. A reused (old) token after the grace window revokes the device. */
export async function refreshCustomerTokens(refreshToken: string, ip?: string, appVersion?: string): Promise<CustomerTokenPair> {
  if (typeof refreshToken !== 'string' || refreshToken.length < 20 || refreshToken.length > 200) {
    throw new CustomerAuthError('Your session has ended. Please sign in again.', 401, 'invalid_grant');
  }
  customerJwtSecret();
  await connectDB();
  const hash = sha256(refreshToken);
  const next = randomToken();
  const now = new Date();
  const device = await CustomerDevice.findOneAndUpdate(
    { refreshTokenHash: hash, revokedAt: { $exists: false }, refreshExpiresAt: { $gt: now } },
    {
      $set: {
        refreshTokenHash: sha256(next),
        previousRefreshTokenHash: hash,
        rotatedAt: now,
        refreshExpiresAt: new Date(now.getTime() + REFRESH_TTL_MS),
        lastSeenAt: now,
        lastIp: ip,
        ...(appVersion ? { appVersion: appVersion.slice(0, 40) } : {}),
      },
    },
    { returnDocument: 'after' }
  ).lean<ICustomerDevice | null>();
  if (!device) {
    const reused = await CustomerDevice.findOne({ previousRefreshTokenHash: hash, revokedAt: { $exists: false } })
      .select('deviceId userId rotatedAt')
      .lean<{ deviceId: string; userId: string; rotatedAt?: Date } | null>();
    if (reused && reused.rotatedAt && now.getTime() - new Date(reused.rotatedAt).getTime() < REFRESH_REUSE_GRACE_MS) {
      // Most likely the app retried after losing the response; don't sign it out
      throw new CustomerAuthError('This refresh token was just used. Use the newest refresh token.', 409, 'refresh_in_progress');
    }
    if (reused) {
      await revokeCustomerDevice(reused.deviceId, 'refresh token reused (possible copy)');
      logger.warn({ deviceId: reused.deviceId, userId: reused.userId }, 'customer refresh token reuse: device revoked');
    }
    throw new CustomerAuthError('Your session has ended. Please sign in again.', 401, 'invalid_grant');
  }
  const user = await loadUser(device.userId);
  if (!user) {
    await revokeCustomerDevice(device.deviceId, 'user no longer exists');
    throw new CustomerAuthError('Your session has ended. Please sign in again.', 401, 'invalid_grant');
  }
  return pairFor(device, user, next);
}

const activeDevices = new Map<string, { userId: string; until: number }>(); // deviceId -> owner, cached until (ms)

export async function revokeCustomerDevice(deviceId: string, reason: string): Promise<boolean> {
  activeDevices.delete(deviceId);
  await connectDB();
  const res = await CustomerDevice.updateOne(
    { deviceId, revokedAt: { $exists: false } },
    // A signed-out device gets no more notifications
    { $set: { revokedAt: new Date(), revokedReason: reason.slice(0, 200) }, $unset: { expoPushToken: '', pushPlatform: '', pushTokenUpdatedAt: '' } }
  );
  return res.modifiedCount > 0;
}

/** Logout with a refresh token instead of an access token (e.g. the access token has expired). */
export async function revokeCustomerDeviceByRefreshToken(refreshToken: string, reason: string): Promise<boolean> {
  if (typeof refreshToken !== 'string' || refreshToken.length < 20 || refreshToken.length > 200) return false;
  await connectDB();
  const device = await CustomerDevice.findOne({ refreshTokenHash: sha256(refreshToken), revokedAt: { $exists: false } })
    .select('deviceId')
    .lean<{ deviceId: string } | null>();
  return device ? revokeCustomerDevice(device.deviceId, reason) : false;
}

/**
 * True while the device is signed in and belongs to `userId`. Positive answers are
 * cached for 30 s per server instance; a revoke on this instance clears the entry at once,
 * other instances notice within 30 s (well inside the 15-minute token lifetime).
 */
export async function isCustomerDeviceActive(deviceId: string, userId: string): Promise<boolean> {
  const cached = activeDevices.get(deviceId);
  if (cached && cached.userId === userId && cached.until > Date.now()) return true;
  await connectDB();
  const device = await CustomerDevice.findOneAndUpdate(
    { deviceId, userId, revokedAt: { $exists: false } },
    [{ $set: { lastSeenAt: { $cond: [{ $lt: ['$lastSeenAt', new Date(Date.now() - 60_000)] }, '$$NOW', '$lastSeenAt'] } } }],
    { updatePipeline: true, projection: { _id: 1 } }
  ).lean();
  if (!device) {
    activeDevices.delete(deviceId);
    return false;
  }
  if (activeDevices.size > 10_000) activeDevices.clear();
  activeDevices.set(deviceId, { userId, until: Date.now() + DEVICE_CACHE_MS });
  return true;
}

/** Test helper. */
export function clearCustomerDeviceCache(): void {
  activeDevices.clear();
}

export interface CustomerAccessClaims {
  userId: string;
  deviceId: string;
  email: string;
  name: string;
}

/**
 * Verifies a customer access token: HS256 signature with CUSTOMER_JWT_SECRET, `typ`,
 * `aud`, `exp`, subject and device id. Device revocation is checked by the caller
 * (isCustomerDeviceActive). Throws CustomerAuthError (401, or 500 when not configured).
 */
export function verifyCustomerAccessToken(token: string): CustomerAccessClaims {
  const secret = customerJwtSecret();
  let decoded: string | jwt.JwtPayload;
  try {
    decoded = jwt.verify(token, secret, { algorithms: ['HS256'], audience: CUSTOMER_AUDIENCE });
  } catch {
    throw new CustomerAuthError('Invalid or expired token', 401, 'invalid_token');
  }
  if (typeof decoded !== 'object' || decoded === null) throw new CustomerAuthError('Invalid token', 401, 'invalid_token');
  const c = decoded as jwt.JwtPayload & { did?: unknown; email?: unknown; name?: unknown; typ?: unknown };
  if (c.typ !== CUSTOMER_ACCESS_TYP) throw new CustomerAuthError('Invalid token type', 401, 'invalid_token');
  if (typeof c.exp !== 'number') throw new CustomerAuthError('Token has no expiry', 401, 'invalid_token');
  if (typeof c.sub !== 'string' || !/^[0-9a-fA-F]{24}$/.test(c.sub)) throw new CustomerAuthError('Invalid token subject', 401, 'invalid_token');
  if (typeof c.did !== 'string' || !c.did) throw new CustomerAuthError('Invalid token device', 401, 'invalid_token');
  if (typeof c.email !== 'string' || !c.email) throw new CustomerAuthError('Invalid token email', 401, 'invalid_token');
  return { userId: c.sub, deviceId: c.did, email: c.email.toLowerCase(), name: typeof c.name === 'string' ? c.name : '' };
}
