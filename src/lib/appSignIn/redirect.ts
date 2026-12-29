/**
 * Where the browser Google sign-in for the apps (GET /api/mobile/auth/google/start) may send
 * its one-time code. Exact strings only; nothing else is ever redirected to.
 *
 * - customer app (phones):  funprinting://auth/callback
 * - customer desktop app:   funprinting-desktop://auth/callback
 * - partner app:            funprintingpartner://auth/callback
 * - NODE_ENV !== 'production' also: Expo Go `exp://<host>:<port>/--/auth/callback` and
 *   Expo dev client `exp+<slug>://auth/callback`, for either app.
 */
export type SignInApp = 'customer' | 'partner';
export type SignInPlatform = 'android' | 'ios' | 'desktop';

export const CUSTOMER_APP_CALLBACK = 'funprinting://auth/callback';
export const CUSTOMER_DESKTOP_CALLBACK = 'funprinting-desktop://auth/callback';
export const PARTNER_APP_CALLBACK = 'funprintingpartner://auth/callback';

const PRODUCTION_REDIRECTS: Record<SignInApp, readonly string[]> = {
  customer: [CUSTOMER_APP_CALLBACK, CUSTOMER_DESKTOP_CALLBACK],
  partner: [PARTNER_APP_CALLBACK],
};

const EXPO_GO = /^exp:\/\/[A-Za-z0-9.-]+(:\d{1,5})?\/--\/auth\/callback$/;
const EXPO_DEV_CLIENT = /^exp\+[a-z0-9-]{1,60}:\/\/auth\/callback$/;

export function isSignInApp(v: unknown): v is SignInApp {
  return v === 'customer' || v === 'partner';
}

export function isAllowedAppRedirect(app: SignInApp, redirectUri: unknown, production = process.env.NODE_ENV === 'production'): redirectUri is string {
  if (typeof redirectUri !== 'string' || redirectUri.length > 200) return false;
  if (PRODUCTION_REDIRECTS[app].includes(redirectUri)) return true;
  if (production) return false;
  return EXPO_GO.test(redirectUri) || EXPO_DEV_CLIENT.test(redirectUri);
}

/** The desktop callback only belongs to platform 'desktop', and 'desktop' only to it (customer app). */
export function redirectMatchesPlatform(redirectUri: string, platform: SignInPlatform): boolean {
  return (redirectUri === CUSTOMER_DESKTOP_CALLBACK) === (platform === 'desktop');
}

/** The app's opaque `state`: echoed back unchanged; printable ASCII, 8 to 512 characters. */
export function isValidAppState(s: unknown): s is string {
  return typeof s === 'string' && s.length >= 8 && s.length <= 512 && /^[\x21-\x7E]+$/.test(s);
}
