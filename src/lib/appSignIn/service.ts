import 'server-only';
import crypto from 'crypto';
import connectDB from '@/lib/mongodb';
import { authKv } from '@/lib/authKv';
import { CustomerAuthError, issueCustomerSession } from '@/lib/customerAuth/service';
import { DeviceAuthError, issuePartnerSession, type TokenPair } from '@/lib/partnerAuth/service';
import { isAppTooOld } from '@/lib/partnerAuth/appVersion';
import { issueOnboardingToken } from '@/lib/partnerOnboarding/token';
import type { AccountUser } from '@/lib/accounts';
import type { SignInApp, SignInPlatform } from '@/lib/appSignIn/redirect';

/**
 * App sign-in (docs/APP_SIGNIN.md): email code, native Google, browser Google. Every method
 * ends in issueAppSession, which hands out the existing app tokens:
 * - customer: CustomerDevice + `customer_access` (src/lib/customerAuth/service.ts)
 * - partner:  PartnerDevice + `partner_access` (src/lib/partnerAuth/service.ts)
 * so refresh, logout and revocation stay on the existing endpoints.
 */

export class AppSignInError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly extra: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = 'AppSignInError';
  }
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export interface AppSessionOptions {
  app: SignInApp;
  platform: SignInPlatform;
  deviceName?: string;
  appVersion?: string;
  ip?: string;
}

const publicUser = (user: AccountUser) => ({ id: String(user._id), email: String(user.email).toLowerCase(), name: user.name || '' });

/** The partner app session body (verify-otp, Google sign-in, POST /api/partner/register). */
export function partnerSessionBody(pair: TokenPair, user: AccountUser): Record<string, unknown> {
  return {
    success: true,
    app: 'partner',
    accessToken: pair.accessToken,
    tokenType: 'Bearer',
    expiresIn: pair.accessTokenExpiresIn,
    refreshToken: pair.refreshToken,
    refreshTokenExpiresAt: pair.refreshTokenExpiresAt,
    deviceId: pair.deviceId,
    partnerId: pair.partnerId,
    user: publicUser(user),
    access_token: pair.accessToken,
    token_type: 'Bearer',
    expires_in: pair.accessTokenExpiresIn,
    refresh_token: pair.refreshToken,
    refresh_token_expires_at: pair.refreshTokenExpiresAt,
    device_id: pair.deviceId,
    partner_id: pair.partnerId,
  };
}

/**
 * Issues the app session for a signed-in user. Response body fields:
 *   all apps: success, app, accessToken, tokenType, expiresIn, refreshToken, refreshTokenExpiresAt, deviceId, user
 *   partner:  partnerId, plus the snake_case fields of /api/partner/device-auth/token
 *             (access_token, token_type, expires_in, refresh_token, refresh_token_expires_at, device_id, partner_id)
 */
export async function issueAppSession(user: AccountUser, opts: AppSessionOptions): Promise<Record<string, unknown>> {
  const userId = String(user._id);
  if (opts.app === 'customer') {
    try {
      const pair = await issueCustomerSession({ userId, deviceName: opts.deviceName, platform: opts.platform, appVersion: opts.appVersion, ip: opts.ip });
      return {
        success: true,
        app: 'customer',
        accessToken: pair.accessToken,
        tokenType: 'Bearer',
        expiresIn: pair.expiresIn,
        refreshToken: pair.refreshToken,
        refreshTokenExpiresAt: pair.refreshTokenExpiresAt,
        deviceId: pair.deviceId,
        user: pair.user,
      };
    } catch (error) {
      if (error instanceof CustomerAuthError) throw new AppSignInError(error.message, error.status, error.code);
      throw error;
    }
  }

  await connectDB();
  // The shop this account owns, or whose team lists its email (docs/PARTNER_TEAM.md)
  const { findPartnerForUser } = await import('@/lib/partnerTeam');
  const partner = (await findPartnerForUser<{ _id: unknown; isActive: boolean; pendingApproval?: boolean }>(userId, { select: '_id isActive pendingApproval', lean: true }))?.partner ?? null;
  // Same rules as /api/partner/device-auth/code: no shop yet, or not approved yet
  if (!partner) {
    // The identity is proven here (email code / Google), so the app may register a shop
    // in-app with POST /api/partner/register (30 min, docs/PAYOUTS.md)
    const pub = publicUser(user);
    const { token } = issueOnboardingToken({ id: pub.id, email: pub.email }, opts.platform);
    // Open team invitations for this (just proven) email: the app offers Accept / Decline
    // before "Register your shop" (POST /api/partner/invites/accept, docs/PARTNER_TEAM.md)
    const { invitesForEmail } = await import('@/lib/partnerTeam');
    const invites = await invitesForEmail(pub.email).catch(() => []);
    throw new AppSignInError('This account has no print shop yet.', 403, 'not_a_partner', {
      applyUrl: '/partner',
      onboardingToken: token,
      email: pub.email,
      name: user.name || null,
      invites,
    });
  }
  // A shop waiting for approval may sign back in to the phone app to finish setup
  // (payouts, profile); order routes still refuse it. Print stations wait for approval.
  const pendingPhone = partner.pendingApproval === true && opts.platform !== 'desktop';
  if (!partner.isActive && !pendingPhone) {
    throw new AppSignInError('Your print shop is waiting for approval.', 403, 'partner_pending_approval', { applyUrl: '/partner/dashboard' });
  }
  const devicePlatform = opts.platform === 'desktop' ? 'desktop' : 'mobile';
  // The same minimum version every partner API call enforces (src/lib/partnerAuth/appVersion.ts)
  const versionHeaders = new Headers({ 'x-app-platform': devicePlatform, ...(opts.appVersion ? { 'x-app-version': opts.appVersion } : {}) });
  if (isAppTooOld(versionHeaders)) {
    throw new AppSignInError('This version of the FunPrinting app is no longer supported. Please update it.', 426, 'upgrade_required');
  }
  try {
    const pair = await issuePartnerSession({
      partnerId: String(partner._id),
      userId,
      deviceName: opts.deviceName,
      platform: devicePlatform,
      appVersion: opts.appVersion,
      ip: opts.ip,
    });
    return partnerSessionBody(pair, user);
  } catch (error) {
    if (error instanceof DeviceAuthError) throw new AppSignInError(error.message, error.status, error.code);
    throw error;
  }
}

// --- Browser Google sign-in: flow (10 min) and one-time code (60 s) ---------------------

export const FLOW_TTL_SECONDS = 600;
export const BROWSER_CODE_TTL_SECONDS = 60;
export const FLOW_COOKIE = 'fp_app_signin';
export const FLOW_COOKIE_PATH = '/api/mobile/auth/google';

export interface SignInFlow {
  app: SignInApp;
  redirectUri: string;
  state: string;
}

export interface BrowserCodeRecord {
  userId: string;
  app: SignInApp;
  redirectUri: string;
}

/** Saves a started browser sign-in; the returned id goes into an HttpOnly cookie of that browser. */
export async function startFlow(flow: SignInFlow): Promise<string> {
  const id = randomToken(24);
  await authKv().set(`appsignin:flow:${sha256(id)}`, JSON.stringify(flow), FLOW_TTL_SECONDS);
  return id;
}

/** Single use. */
export async function consumeFlow(id: string | undefined | null): Promise<SignInFlow | null> {
  if (!id || id.length < 20 || id.length > 100) return null;
  const raw = await authKv().getdel(`appsignin:flow:${sha256(id)}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SignInFlow;
  } catch {
    return null;
  }
}

/** The code the browser hands to the app: 60 s, single use, bound to user + app + redirect URI. Stored hashed. */
export async function issueBrowserCode(record: BrowserCodeRecord): Promise<string> {
  const code = randomToken(32);
  await authKv().set(`appsignin:code:${sha256(code)}`, JSON.stringify(record), BROWSER_CODE_TTL_SECONDS);
  return code;
}

/**
 * Consumes a code. The code is spent even when app or redirect URI do not match, so a
 * stolen code cannot be retried against the right values.
 */
export async function consumeBrowserCode(code: string, app: SignInApp, redirectUri: string): Promise<BrowserCodeRecord | null> {
  if (typeof code !== 'string' || code.length < 20 || code.length > 100) return null;
  const raw = await authKv().getdel(`appsignin:code:${sha256(code)}`);
  if (!raw) return null;
  let record: BrowserCodeRecord;
  try {
    record = JSON.parse(raw) as BrowserCodeRecord;
  } catch {
    return null;
  }
  const appOk = safeEqual(record.app, app);
  const redirectOk = safeEqual(record.redirectUri, redirectUri);
  return appOk && redirectOk ? record : null;
}
