# Customer app sign-in

The customer mobile app (Expo, scheme `funprinting://`, `com.funprinting.customer`) signs
customers in through the website and then calls the customer APIs with a bearer token.
Same design as the partner apps (docs/PARTNER_AUTH.md), with its own secret, token type,
audience and collections. Code: `src/lib/customerAuth/`, `src/models/CustomerDevice.ts`,
`src/models/CustomerAuthCode.ts`, `src/app/customer/app-auth/`, `src/app/api/customer/`.

## Flow (authorization code + PKCE S256)

1. The app makes a random `code_verifier` (43–128 chars of `A-Z a-z 0-9 . _ ~ -`) and opens
   the system browser at

       GET /customer/app-auth?code_challenge=<base64url(sha256(verifier))>&code_challenge_method=S256&state=<random>&redirect_uri=funprinting://callback

2. The page sends signed-out visitors to `/auth/signin?callbackUrl=...` and back. It then
   asks "Sign in to the FunPrinting app as <email>?".
   - Continue: `POST /api/customer/device-auth/code` (session cookie, JSON)
     `{ code_challenge, code_challenge_method: 'S256', state, redirect_uri, deviceName?, platform? }`
     → `{ success: true, code }`. The code is valid 60 s, single use, stored as a SHA-256
     hash with the challenge and the user id. The page opens
     `funprinting://callback?code=<code>&state=<state>`.
   - Cancel: opens `funprinting://callback?error=access_denied&state=<state>`.
3. The app checks `state` and calls

       POST /api/customer/device-auth/token { code, code_verifier, deviceName?, platform?, appVersion? }
       → { accessToken, tokenType: 'Bearer', expiresIn: 900, refreshToken, refreshTokenExpiresAt, deviceId, user: { id, email, name } }

4. Refresh before the access token expires:

       POST /api/customer/device-auth/refresh { refreshToken, appVersion? } → same body as /token

   The refresh token rotates on every call; keep only the newest.
   - `409 refresh_in_progress`: the token was rotated less than 60 s ago (a retried request).
   - `401 invalid_grant`: signed out. Presenting an old refresh token after the 60 s grace
     revokes the device (copied token).
5. Sign out: `POST /api/customer/device-auth/logout` with `Authorization: Bearer <accessToken>`
   (or body `{ refreshToken }` if the access token has expired) → `{ success: true }`.

Errors from these endpoints: `{ error: 'invalid_request' | 'invalid_grant' | 'refresh_in_progress' | 'login_required' | 'server_error', error_description }`.
`platform` is `ios`, `android`, or anything else (stored as `other`).

## redirect_uri

- Production: exactly `funprinting://callback`.
- `NODE_ENV !== 'production'` also allows Expo development URLs: `exp://<host>:<port>/--/callback`
  (Expo Go) and `exp+<slug>://callback` (dev client).

## Access token

HS256 JWT signed with `CUSTOMER_JWT_SECRET`, 15 minutes:
`{ sub: User._id, did: deviceId, email, name, typ: 'customer_access', aud: 'funprinting-customer-app' }`.

`requireUser(request)` (src/lib/authz.ts) accepts the NextAuth session or this bearer token.
It verifies the signature, `typ`, `aud`, `exp`, and that the device is not revoked (a
positive device check is cached 30 s per server instance). If a bearer token is sent it
must be valid; the session is not used as a fallback. Partner tokens are refused, and
customer tokens are refused by partner auth. App requests never get admin rights, even for
an allowlisted admin email.

Bearer works on: uploads (`/api/upload-presign`, `upload-finalize`, `upload-file`,
`upload-raw-file`), `/api/photo-sheet`, `/api/checkout`, `/api/checkout/template`,
`/api/orders`, `/api/orders/[id]` (+ `pay`, `choose`, `collect-qr`), `/api/payments/[ref]`,
`/api/chat/**` (customer side), `/api/cod/eligibility`, `/api/user/**`, `/api/customer/me`,
template browse (`GET /api/templates`, `GET /api/templates/[id]`), fill
(`generate-fill-pdf`, `generation-status`, `download-filled`), `/api/extract-placeholders`,
and the file preview `/api/admin/pdf-viewer` (own orders only). Template authoring
(create/edit/delete/earnings/my-templates) and admin/partner APIs stay web-session only.

## Configuration

    CUSTOMER_JWT_SECRET=   # >= 32 chars, different from PARTNER_JWT_SECRET and NEXTAUTH_SECRET

Unset, short, or shared with another secret: the sign-in endpoints answer
`500 server_error` ("Customer app sign-in is not configured on the server") and bearer
requests get 500. The website itself keeps working. The startup env check
(src/lib/env.ts) also reports a short or shared value.

The code, token and refresh endpoints are rate limited per IP (60 per 10 minutes each,
`customerDeviceAuthRateLimit`). No CORS headers are sent; the native app doesn't need them.
