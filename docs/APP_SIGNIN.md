# App sign-in (customer app, partner app, customer desktop app)

How the FunPrinting apps sign users in, modelled on CampusFleet's mobile sign-in. Build the
app screens against the contracts below.

| App | Scheme | `app` | `platform` |
|---|---|---|---|
| Customer phone app (Expo, `com.funprinting.customer`) | `funprinting://` | `customer` | `android` / `ios` |
| Partner phone app (Expo) | `funprintingpartner://` | `partner` | `android` / `ios` |
| Customer desktop app (the website in an Electron window) | `funprinting-desktop://` | `customer` | `desktop` |

Sign-in methods:

1. **Email code**: `POST /api/auth/send-otp { purpose: 'app_signin' }`, then `POST /api/mobile/auth/verify-otp`.
2. **Google, native** (first choice on phones): the app's Google SDK gives an ID token, then `POST /api/mobile/auth/google/native`.
3. **Google, browser** (only when native Google cannot run or fails, or on desktop): `GET /api/mobile/auth/google/start` in the system browser, then `POST /api/mobile/auth/google/exchange`.

Every method returns the **existing** app tokens, so all existing APIs keep working:

- `app: 'customer'`: a `CustomerDevice` plus a 15-minute `customer_access` JWT and a rotating 30-day refresh token (`src/lib/customerAuth/service.ts`).
- `app: 'partner'`: a `PartnerDevice` plus a 15-minute `partner_access` JWT and a rotating 30-day refresh token (`src/lib/partnerAuth/service.ts`). Refresh, revocation from the dashboard, the WSS disconnect and the minimum app version work as for the PKCE sign-in.

Refresh and sign-out stay on the existing endpoints (see [Refresh and sign-out](#refresh-and-sign-out)).

The older PKCE sign-in through the website (`/customer/app-auth`, `/partner/desktop-auth`) still works. See [PKCE sign-in](#pkce-sign-in-through-the-website-still-supported) and docs/PARTNER_AUTH.md.

Code: `src/app/api/mobile/auth/**`, `src/lib/appSignIn/**`, `src/lib/accounts.ts`, `src/lib/otp-store.ts`, `src/lib/authKv.ts`, `src/app/auth/app-signin/page.tsx`. Tests: `src/lib/appSignIn/__tests__/appSignIn.integration.test.ts`, `src/lib/__tests__/otpStore.test.ts`.

---

## Common request fields

| Field | Type | Required | Notes |
|---|---|---|---|
| `app` | `'customer' \| 'partner'` | yes | Which tokens to issue |
| `platform` | `'android' \| 'ios' \| 'desktop'` | yes | Customer device platform. Partner: `desktop` gives a `desktop` device; `android` and `ios` give a `mobile` device |
| `deviceName` | string, at most 100 characters | no | Shown in the device lists. Defaults: "FunPrinting app", "FunPrinting desktop", "Partner device" |
| `appVersion` | string, at most 40 characters | no | Stored on the device. Partner app: checked against `MIN_MOBILE_APP_VERSION` / `MIN_DESKTOP_APP_VERSION` (426 below the minimum, also when missing while a minimum is set) |

All bodies are JSON (`Content-Type: application/json`). Every response has `Cache-Control: no-store`.

## Success response (all three sign-in endpoints)

Customer app:

```json
{
  "success": true,
  "app": "customer",
  "accessToken": "<customer_access JWT>",
  "tokenType": "Bearer",
  "expiresIn": 900,
  "refreshToken": "<opaque>",
  "refreshTokenExpiresAt": "2025-07-01T10:00:00.000Z",
  "deviceId": "cdev_…",
  "user": { "id": "<User._id>", "email": "a@b.com", "name": "Asha" }
}
```

These are the same fields as `POST /api/customer/device-auth/token`, plus `success` and `app`.

Partner app: the same camelCase fields plus `partnerId`, and the snake_case fields of `POST /api/partner/device-auth/token`, so the existing partner refresh code keeps working:

```json
{
  "success": true,
  "app": "partner",
  "accessToken": "<partner_access JWT>", "tokenType": "Bearer", "expiresIn": 900,
  "refreshToken": "<opaque>", "refreshTokenExpiresAt": "…", "deviceId": "dev_…", "partnerId": "<Partner._id>",
  "user": { "id": "…", "email": "…", "name": "…" },
  "access_token": "…", "token_type": "Bearer", "expires_in": 900,
  "refresh_token": "…", "refresh_token_expires_at": "…", "device_id": "dev_…", "partner_id": "…"
}
```

## Error response

```json
{ "success": false, "code": "not_a_partner", "error": "This account has no print shop yet.", "applyUrl": "/partner",
  "onboardingToken": "po1.…", "email": "owner@example.com", "name": "Owner" }
```

Show `error` to the user and branch on `code`. Codes used by all three endpoints:

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `invalid_request` | Missing or invalid field |
| 403 | `not_a_partner` | `app: 'partner'`, and the account has no Partner record. `applyUrl: '/partner'` (open `<web>/partner` in the browser). Also `onboardingToken` (30 min), `email`, `name` (may be null): register the shop in-app with `POST /api/partner/register` (docs/PAYOUTS.md) |
| 403 | `partner_pending_approval` | Partner record exists but is not approved yet (`isActive: false`). `applyUrl: '/partner/dashboard'`. This is the same rule as `/api/partner/device-auth/code` |
| 403 | `partner_inactive` | The partner was deactivated between the check and the sign-in |
| 426 | `upgrade_required` | Partner app below the minimum version |
| 429 | (rate limit) | `{ success: false, error, retryAfter }` plus a `Retry-After` header |
| 500 | `server_error` | `CUSTOMER_JWT_SECRET` / `PARTNER_JWT_SECRET` missing on the server |
| 503 | `not_configured` | Redis or `OTP_PEPPER` missing in production, or Google not set up |
| 503 | `server_error` | Unexpected failure; try again |

The user is found or created exactly as the website does for that method (`src/lib/accounts.ts`). For `app: 'partner'` this means a first sign-in still creates the User; the 403 then sends them to `/partner` to apply.

---

## 1. Email code

### Send the code

```
POST /api/auth/send-otp
{ "email": "a@b.com", "purpose": "app_signin" }
→ 200 { "success": true, "message": "OTP sent successfully" }
```

- The email subject is "FunPrinting - Your sign-in code". Without `purpose` (or with `purpose: 'verify'`), the route sends the website's email-verification code as before.
- 400: missing or invalid email, or unknown `purpose`. 429: more than 5 sends per 10 minutes per email or per IP. 500: mail not configured, or the code store is not available.

### Check the code and sign in

```
POST /api/mobile/auth/verify-otp
{ "email": "a@b.com", "otp": "123456", "app": "customer", "platform": "android", "deviceName": "Pixel 8", "appVersion": "1.4.0" }
→ 200 <success response>
```

| HTTP | `code` | Meaning |
|---|---|---|
| 401 | `invalid_otp` | Wrong code. `attemptsLeft` says how many tries are left |
| 401 | `otp_expired` | No code for this email: expired (10 min), already used, or never sent |
| 429 | `too_many_attempts` | 5 tries used up; the code is deleted. Request a new one |
| 429 | (rate limit) | More than 10 checks per 10 minutes per email or per IP |

Accounts:
- **New email**: a new verified customer account (`provider: 'email'`, `emailVerified: true`, `name` = the part before `@`, no password, no phone). The website's profile pages ask for the rest. The user can set a password with "Forgot password".
- **Existing account**: `lastLogin` is updated. If the account was registered on the website but never verified, the code verifies it (the same effect as the verification link), and **its password is removed**. Whoever registered it never proved they own the address, so a password they chose must not keep working.

Code storage (`src/lib/otp-store.ts`): Upstash Redis, shared by every server instance. Only `HMAC-SHA256(OTP_PEPPER, purpose + email + code)` is stored. Each code lasts 10 minutes, allows at most 5 tries (right or wrong), and works once. A new code replaces the previous one and resets the tries. Website verification codes and app sign-in codes are kept apart, so neither works for the other. Without Redis the store uses process memory, which is only allowed outside production.

---

## 2. Google, native (phones)

The app uses the platform Google SDK (Android Credential Manager via `react-native-nitro-google-signin` or `@react-native-google-signin/google-signin`, iOS Google Sign-In). It configures the SDK with **`webClientId` / `serverClientId` = `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`**, which must equal the server's `GOOGLE_CLIENT_ID` (the web OAuth client). The SDK then returns an ID token whose audience is the web client.

```
POST /api/mobile/auth/google/native
{ "idToken": "<Google ID token>", "app": "customer", "platform": "android", "deviceName": "Pixel 8", "appVersion": "1.4.0" }
→ 200 <success response>
```

The server (`src/lib/appSignIn/googleIdToken.ts`) checks:
- the RS256 signature against Google's keys from `https://www.googleapis.com/oauth2/v3/certs`, cached for the response's `max-age`;
- `iss` is `accounts.google.com` or `https://accounts.google.com`;
- `aud` equals `GOOGLE_CLIENT_ID`;
- the token has not expired (30 s clock tolerance);
- `email` is present and `email_verified` is true.

| HTTP | `code` | Show / do |
|---|---|---|
| 503 | `not_configured` | `GOOGLE_CLIENT_ID` is not set on the server. Offer the email code |
| 503 | `keys_unavailable` | Google's keys could not be fetched. Retry, or use the email code |
| 401 | `wrong_audience` | The app's `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` is not the server's `GOOGLE_CLIENT_ID` (a build setup error) |
| 401 | `expired` | "Google sign-in took too long. Please try again." |
| 401 | `email_not_verified` | "Your Google account email is not verified." |
| 401 | `invalid` | Bad signature, issuer, key or claims |

The user is found or created like the website's NextAuth Google sign-in (`findOrCreateGoogleUser`). A user with the same email or Google id gets `lastLogin` and the Google picture. A new user gets `provider: 'google'`, `providerId` = Google `sub`, `emailVerified: true`, `profilePicture`, `role: 'customer'` and `phone: ''`.

App rule, as in CampusFleet's `google-signin.ts`: use the browser automatically **only** when the native picker cannot run (iOS without the module, no native module in the build, no Play services). After the user has seen Google's picker, show the error and offer "Use the browser instead" as an explicit choice.

**Android setup**: register the app's package name and **SHA-1** (the upload key and the Play app-signing key, plus the debug key for development builds) on an **Android** OAuth client in the **same Google Cloud project** as the web client. Without it the SDK fails with `DEVELOPER_ERROR`. The Android client id is never sent to the server; the server only checks the web client id.

---

## 3. Google, browser fallback (and the desktop app)

```
1. app → system browser / auth session:
   GET /api/mobile/auth/google/start?app=customer&redirect_uri=funprinting://auth/callback&state=<random ≥ 8 chars>

2. server → 302 /auth/app-signin  (sets HttpOnly cookie fp_app_signin, Path=/api/mobile/auth/google, 10 min)
   page → NextAuth signIn('google', { callbackUrl: '/api/mobile/auth/google/complete' }, { prompt: 'select_account' })
   → Google → /api/auth/callback/google (website session created as for any website sign-in)
   → GET /api/mobile/auth/google/complete

3. server → 302 <redirect_uri>?code=<one-time code>&state=<state>
        or 302 <redirect_uri>?error=<login_required|not_configured|server_error>&state=<state>

4. app checks `state` equals the one it generated, then:
   POST /api/mobile/auth/google/exchange
   { "code": "…", "redirectUri": "funprinting://auth/callback", "app": "customer", "platform": "ios", "deviceName": "iPhone", "appVersion": "1.4.0" }
   → 200 <success response>
```

Allowed `redirect_uri` values (exact strings):

| `app` | Production | Also when `NODE_ENV !== 'production'` |
|---|---|---|
| `customer` | `funprinting://auth/callback` (phones), `funprinting-desktop://auth/callback` (desktop) | `exp://<host>:<port>/--/auth/callback`, `exp+<slug>://auth/callback` |
| `partner` | `funprintingpartner://auth/callback` | same Expo forms |

Rules:
- A wrong `app`, `redirect_uri` or `state` gets a plain 400 page from `/start`, never a redirect. The server cannot be used as an open redirect.
- The code is valid for **60 s**, works **once**, is stored hashed in Redis, and is bound to the user, the `app` and the `redirect_uri`. `exchange` must send the same `app` and `redirectUri`. A mismatch spends the code: 401 `invalid_code`.
- `funprinting-desktop://auth/callback` goes only with `platform: 'desktop'`, and `platform: 'desktop'` only with that callback (otherwise 400 `invalid_request`).
- Login CSRF: `state` is generated by the app, echoed unchanged, and checked by the app. The app must ignore any callback it did not start, and any callback whose `state` differs. The flow cookie binds steps 1 to 3 to one browser, and works once. `/complete` without it shows a 400 page.
- If Google sign-in is cancelled or fails in the browser, NextAuth shows the website's sign-in page and no callback reaches the app. The app treats a dismissed browser as "cancelled".
- Side effect: the system browser stays signed in to the website, as after any website Google sign-in.

`exchange` errors: 401 `invalid_code` (expired, used, or for another app or redirect URI), plus the common codes.

Expo: `WebBrowser.openAuthSessionAsync(startUrl, redirectUri)` returns the callback URL. Parse `code`, `state` and `error` from it.

---

## 4. Customer desktop app: website session

The desktop app shows the website, so it needs the website's own session cookie. Google blocks sign-in inside embedded browsers, so:

1. When the page starts Google sign-in, the app opens
   `<web>/api/mobile/auth/google/start?app=customer&redirect_uri=funprinting-desktop://auth/callback&state=<random>`
   in the **default browser**. It remembers `state` for 10 minutes.
2. The OS delivers `funprinting-desktop://auth/callback?code=…&state=…` to the app (macOS `open-url`; Windows and Linux `second-instance` argv; single-instance lock). The app rejects the callback unless it started a sign-in in the last 10 minutes and `state` matches.
3. `POST /api/mobile/auth/google/exchange { code, redirectUri: 'funprinting-desktop://auth/callback', app: 'customer', platform: 'desktop', deviceName, appVersion }` returns the customer session.
4. Turn it into the website cookie, using the window's session (`session.fetch` / `net.request` with `useSessionCookies`), so `Set-Cookie` lands in the window's cookie jar:

   ```
   POST /api/mobile/auth/desktop-session
   Authorization: Bearer <accessToken from step 3>
   → 200 { "success": true, "user": { "id", "email", "name" }, "expires": "<ISO date>" }
     Set-Cookie: __Secure-next-auth.session-token=<NextAuth JWT>; Path=/; Expires=…; HttpOnly; Secure; SameSite=Lax[; Domain=<COOKIE_DOMAIN>]
   ```

   The cookie is the one a website sign-in sets. Its claims come from NextAuth's default token passed through the `jwt` callback of `src/lib/auth.ts` (`name`, `email`, `picture`, `sub`, `id`, `image`, `role`). It is encoded with `next-auth/jwt` and `NEXTAUTH_SECRET` and lasts 30 days (NextAuth's `maxAge`). The cookie name, `Secure` flag and `Domain` follow `getAuthOptions(host)`: `__Secure-` and `Secure` on https, `Domain` from `COOKIE_DOMAIN` when the host matches it, outside Vercel previews. On a plain-http dev server the cookie is `next-auth.session-token` without `Secure`, as NextAuth itself sets it there.

   **One shot**: this call signs the desktop `CustomerDevice` out, so the refresh token from step 3 stops working at once and no long-lived token stays on disk. The app should still call `POST /api/customer/device-auth/logout { refreshToken }` and drop both tokens. That call may answer 401 because the device is already signed out; ignore it.

   | HTTP | `code` | Meaning |
   |---|---|---|
   | 401 | `invalid_token` | Missing, expired or forged token, or not a customer token (partner tokens and website JWTs are refused) |
   | 401 | `device_signed_out` | Device already signed out (for example, this call already ran) |
   | 403 | `not_desktop` | The token comes from a phone sign-in (`platform` other than `desktop`) |
5. Reload `/`.

Email sign-in on desktop needs no app work: it is the website's own form in the window.

---

## Refresh and sign-out

Unchanged.

**Customer app**
- `POST /api/customer/device-auth/refresh { refreshToken, appVersion? }` returns the same body as the token endpoint (without `success` and `app`). The refresh token rotates on every call; keep only the newest one. 409 `refresh_in_progress`: the token was rotated less than 60 s ago (a retry), so use the newest one. 401 `invalid_grant`: signed out. An old refresh token presented after the 60 s grace window revokes the device.
- `POST /api/customer/device-auth/logout` with `Authorization: Bearer <accessToken>`, or body `{ refreshToken }`, returns `{ success: true }`.
- Errors from these endpoints: `{ error: 'invalid_request' | 'invalid_grant' | 'refresh_in_progress' | 'server_error', error_description }`.

**Partner app**
- `POST /api/partner/device-auth/token { grant_type: 'refresh_token', refresh_token, app_version? }` returns `{ access_token, token_type, expires_in, refresh_token, refresh_token_expires_at, device_id, partner_id }`.
- Sign-out: `DELETE /api/partner/devices { deviceId }` with the partner bearer token. See docs/PARTNER_AUTH.md.

## Tokens

- `customer_access`: HS256 with `CUSTOMER_JWT_SECRET`, 15 minutes, `{ sub: User._id, did: deviceId, email, name, typ: 'customer_access', aud: 'funprinting-customer-app' }`. `requireUser(request)` (`src/lib/authz.ts`) accepts the NextAuth session or this bearer token. It checks the signature, `typ`, `aud`, `exp`, and that the device is not revoked; a positive device check is cached for 30 s per instance. If a bearer token is sent, it must be valid; the session is not used as a fallback. App requests never get admin rights.
- `partner_access`: HS256 with `PARTNER_JWT_SECRET`, 15 minutes, `{ sub: User._id, partnerId, did, role: 'partner', typ: 'partner_access' }`. See docs/PARTNER_AUTH.md.

Customer bearer works on: uploads (`/api/upload-presign`, `upload-finalize`, `upload-file`, `upload-raw-file`), `/api/photo-sheet`, `/api/checkout`, `/api/checkout/template`, `/api/orders`, `/api/orders/[id]` (+ `pay`, `choose`, `collect-qr`), `/api/payments/[ref]`, `/api/chat/**` (customer side), `/api/cod/eligibility`, `/api/user/**`, `/api/customer/me`, template browse (`GET /api/templates`, `GET /api/templates/[id]`), fill (`generate-fill-pdf`, `generation-status`, `download-filled`), `/api/extract-placeholders`, and the file preview `/api/admin/pdf-viewer` (own orders only). Template authoring and admin/partner APIs stay web-session only.

## PKCE sign-in through the website (still supported)

Customer app:
1. The app makes a random `code_verifier` (43–128 characters of `A-Z a-z 0-9 . _ ~ -`) and opens
   `GET /customer/app-auth?code_challenge=<base64url(sha256(verifier))>&code_challenge_method=S256&state=<random>&redirect_uri=funprinting://callback`.
2. The page sends signed-out visitors to `/auth/signin` and back, then asks for confirmation. It calls `POST /api/customer/device-auth/code` (session cookie, JSON) `{ code_challenge, code_challenge_method: 'S256', state, redirect_uri, deviceName?, platform? }`, which returns `{ success: true, code }`. The code lasts 60 s and works once. The page then opens `funprinting://callback?code=…&state=…`, or `?error=access_denied&state=…` on cancel.
3. `POST /api/customer/device-auth/token { code, code_verifier, deviceName?, platform?, appVersion? }` returns `{ accessToken, tokenType, expiresIn: 900, refreshToken, refreshTokenExpiresAt, deviceId, user }`.

Allowed `redirect_uri` there: `funprinting://callback`; outside production also `exp://<host>:<port>/--/callback` and `exp+<slug>://callback`. Partner apps: docs/PARTNER_AUTH.md.

---

## Configuration

Server (`env.template`, validated in `src/lib/env.ts`):

| Variable | Needed for | Notes |
|---|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google (native and browser) | The **web** OAuth client. `GOOGLE_CLIENT_ID` is also the required `aud` of native ID tokens. The browser flow needs the website's normal redirect URI `<web>/api/auth/callback/google` on this client (already set for the website) |
| `OTP_PEPPER` | Email codes | **New. Required in production**, at least 32 characters. HMAC key for stored codes. Changing it only invalidates codes sent in the last 10 minutes |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Email codes, browser codes, rate limits | Required in production. Without them, outside production, codes are kept in process memory |
| `CUSTOMER_JWT_SECRET` | Customer tokens | At least 32 characters, different from `PARTNER_JWT_SECRET` and `NEXTAUTH_SECRET` |
| `PARTNER_JWT_SECRET` | Partner tokens | At least 32 characters |
| `NEXTAUTH_SECRET`, `NEXTAUTH_URL`, `COOKIE_DOMAIN` | Desktop website session | Same values the website uses |
| `MIN_MOBILE_APP_VERSION`, `MIN_DESKTOP_APP_VERSION` | Partner app floor | Optional |

Apps (build time):

| Variable | Value |
|---|---|
| `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` | **Equal to the server's `GOOGLE_CLIENT_ID`**. Passed as `webClientId` / `serverClientId` to the Google SDK. A different value gives 401 `wrong_audience` |
| Android OAuth client | Package name + SHA-1 of each signing key, in the same Google Cloud project as the web client (otherwise `DEVELOPER_ERROR` on the phone) |
| iOS | `iosClientId` of an iOS OAuth client in the same project, and its reversed client id as a URL scheme (Google Sign-In for iOS). The ID token's audience is still the web client when `webClientId` is set |

Rate limits (per IP unless noted; Upstash, `src/lib/ratelimit.ts`):
- `send-otp`: 5 per 10 minutes per IP and per email.
- `verify-otp`: 10 per 10 minutes per IP and per email. These limits fail closed when Redis is down.
- `google/native`, `google/start`, `google/exchange`, `desktop-session`: 30 per 10 minutes each (`appSignInRateLimit`).
- Each email code also allows only 5 tries.

No CORS headers are sent; the native apps don't need them.
