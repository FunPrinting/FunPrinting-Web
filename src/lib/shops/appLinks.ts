/**
 * Deep-link verification files, so links to /s/<code> and /orders/<id> open the customer
 * app when it is installed (Android App Links, iOS Universal Links) and the website
 * otherwise. Served at /.well-known/assetlinks.json and
 * /.well-known/apple-app-site-association, on the domain in NEXT_PUBLIC_SHOP_LINK_BASE.
 *
 * Env:
 *   ANDROID_APP_PACKAGE               default com.funprinting.customer
 *   ANDROID_SHA256_CERT_FINGERPRINTS  comma-separated signing certificate SHA-256 fingerprints
 *   APPLE_TEAM_ID                     10-character Apple developer team id
 *   IOS_BUNDLE_ID                     default com.funprinting.customer
 */

export const APP_LINK_PATHS = ['/s/*', '/orders/*'];
export const DEFAULT_APP_ID = 'com.funprinting.customer';

type Env = Record<string, string | undefined>;

const list = (v?: string) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** Android Digital Asset Links. Empty until a signing fingerprint is configured. */
export function assetLinks(env: Env = process.env) {
  const fingerprints = list(env.ANDROID_SHA256_CERT_FINGERPRINTS).map((f) => f.toUpperCase());
  if (!fingerprints.length) return [];
  return [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: env.ANDROID_APP_PACKAGE?.trim() || DEFAULT_APP_ID, sha256_cert_fingerprints: fingerprints },
    },
  ];
}

/** Apple App Site Association (both the iOS 13+ `components` and the older `paths` form). */
export function appleAppSiteAssociation(env: Env = process.env) {
  const team = env.APPLE_TEAM_ID?.trim();
  const appID = team ? `${team}.${env.IOS_BUNDLE_ID?.trim() || DEFAULT_APP_ID}` : null;
  return {
    applinks: {
      apps: [],
      details: appID
        ? [{ appIDs: [appID], appID, components: APP_LINK_PATHS.map((p) => ({ '/': p })), paths: APP_LINK_PATHS }]
        : [],
    },
  };
}
