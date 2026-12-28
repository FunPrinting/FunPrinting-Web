/**
 * Where the customer app sign-in page may send a one-time code. Shared by the
 * /customer/app-auth page and POST /api/customer/device-auth/code (no server-only
 * imports, so the page can use it too).
 *
 * - Production: exactly `funprinting://callback`.
 * - Development (NODE_ENV !== 'production') also allows Expo URLs:
 *     exp://<host>:<port>/--/callback          (Expo Go)
 *     exp+<slug>://callback                    (Expo dev client)
 */
export const CUSTOMER_APP_REDIRECT_URI = 'funprinting://callback';

export function isAllowedCustomerRedirect(redirectUri: unknown, production = process.env.NODE_ENV === 'production'): redirectUri is string {
  if (typeof redirectUri !== 'string' || redirectUri.length > 300) return false;
  if (redirectUri === CUSTOMER_APP_REDIRECT_URI) return true;
  if (production) return false;
  return /^exp:\/\/[A-Za-z0-9.:_/-]+$/.test(redirectUri) || /^exp\+[a-z0-9-]+:\/\/[A-Za-z0-9._/-]*$/.test(redirectUri);
}

/** PKCE S256 challenge: base64url(SHA-256), 43 characters, no padding. */
export function isValidCodeChallenge(c: unknown): c is string {
  return typeof c === 'string' && /^[A-Za-z0-9_-]{43}$/.test(c);
}

/** The app's opaque `state`: echoed back in the redirect; only its size is checked. */
export function isValidState(s: unknown): s is string {
  return typeof s === 'string' && s.length >= 1 && s.length <= 512 && /^[\x21-\x7E]+$/.test(s);
}
