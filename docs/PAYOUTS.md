# Partner onboarding and payouts

Shop owners never need their own Razorpay account. They sign in (partner app or website),
register the shop, and enter a UPI ID or a bank account. The server creates a Razorpay Route
**linked account** for the shop and stores only masked details. Each prepaid order's partner
share is then sent to that account with a Route transfer (`src/lib/payments/links.ts`).

## Flow

1. **Sign in** in the partner app (`/api/mobile/auth/verify-otp`, `/google/native`,
   `/google/exchange`). A user without a shop gets
   `403 { success:false, code:'not_a_partner', error, applyUrl:'/partner', onboardingToken, email, name }`.
   `onboardingToken` is issued only for `app:'partner'` after the identity is proven. It is an
   HMAC-SHA256 token (`po1.<claims>.<sig>`, key derived from `NEXTAUTH_SECRET` for this purpose
   only), claims `{ purpose:'partner_onboarding', sub:userId, email, platform, iat, exp }`,
   valid 30 minutes (`src/lib/partnerOnboarding/token.ts`). It is not a JWT and is accepted
   nowhere except `/api/partner/register`.
2. **Register**: `POST /api/partner/register` with `Authorization: Bearer <onboardingToken>`
   (or the website session from the partner dashboard).
   Body: `{ shopName (2-80), ownerName (2-80), phone (Indian 10-digit, +91/0 allowed), address:{ line1, line2?, city, state, pincode (6 digits) }, location?:{ lat, lng }, deviceName?, appVersion? }`.
   Creates the Partner waiting for approval (`isActive:false`, `pendingApproval:true`) and its shop 1
   (`src/lib/partnerOnboarding/register.ts`), and emails the admins.
   - App: `201 { success:true, session }`. `session` is the exact body of a partner
     `verify-otp` success (`partnerSessionBody` in `src/lib/appSignIn/service.ts`). A retry for
     a user who already has a shop returns `200 { success:true, session }` (no second shop);
     a deactivated shop gets `409 already_partner`.
   - Web: `201 { success:true, session:null, partner }`; again: `409 { code:'already_partner' }`.
   - Errors: `400 invalid_request { field? }`, `401 invalid_token | onboarding_expired`, `426 upgrade_required`, `429`.
   - `pendingApproval` lets the new shop sign in and refresh its app session to finish setup
     (payouts, profile). Order routes still refuse it until an admin approves (they check
     `isActive`). Approving or deactivating clears `pendingApproval`. Signing in again with
     email/Google while pending still answers `403 partner_pending_approval` (unchanged).
3. **Payouts**: `GET /api/partner/payout` / `POST /api/partner/payout` (partner app bearer
   session or website session; pending shops allowed).

## Payout API

`GET` → `{ payout: null | { method:'upi'|'bank_account', display, beneficiaryName, status:'pending'|'active'|'failed', failureReason?, updatedAt } }`

`POST` body, one of:

```json
{ "method": "upi", "vpa": "name@okaxis", "beneficiaryName": "Ravi Kumar" }
{ "method": "bank_account", "accountNumber": "50100123456789", "confirmAccountNumber": "50100123456789", "ifsc": "HDFC0001234", "beneficiaryName": "Ravi Kumar" }
```

Returns the same shape as `GET`. Errors (`{ success:false, code, error, field? }`):

| Status | code | When |
| --- | --- | --- |
| 400 | `invalid_payout` | Validation (account numbers differ, IFSC `^[A-Z]{4}0[A-Z0-9]{6}$`, 9-18 digits, VPA format, name), or the shop has no phone number (`field:'phone'`) |
| 422 | `payout_rejected` | Razorpay could not verify the details (VPA inactive, name mismatch, bank check failed) |
| 503 | `payouts_unavailable` | Route not enabled (Razorpay 401/403), keys missing, Razorpay down or an unresolvable 409 |
| 429 | | More than 5 tries per hour per partner |

Display masks: UPI `ra••••@okaxis` (first 2 handle characters + full PSP), bank
`HDFC0001234 •••• 6789` (IFSC + last 4).

## Razorpay call (`src/lib/payments/linkedAccount.ts`)

`POST https://api.razorpay.com/v2/accounts` with basic auth `RAZORPAY_KEY_ID:RAZORPAY_KEY_SECRET`,
an `Idempotency-Key` (hash of partner + details, so a retried save does not create a second
account), a 15 s timeout, and the composite body:
`{ type:'route', tnc_accepted:true, reference_id:<partnerId>, legal_business_name (shop name, padded to 4+ chars), business_type:'individual', email (owner), phone (shop, 10 digits), settlement_accounts:[…] }`.

| Razorpay answer | Result |
| --- | --- |
| 200/201 | saved; status from the settlement account (`active`/`activated`/`verified` → active, `failed`/`rejected` → failed, anything else → pending) |
| 409 | reference already linked: if the body names the `acc_` id, that account's settlement account is updated (`PATCH /v2/accounts/{id}`); otherwise 503 |
| 400/422 | 422 `payout_rejected` with Razorpay's description |
| 401/403 | 503 `payouts_unavailable` (logged as an error for the owner) |
| other / network | 503 `payouts_unavailable` |

When the shop already has a linked account, a new save PATCHes its settlement account instead
of creating another account. UPI is verified synchronously (usually `active` at once); bank
accounts go through a penny drop (`pending`).

**Status refresh**: `GET /api/partner/payout` re-reads a `pending` payout from
`GET /v2/accounts/{id}` when it was last checked over 5 minutes ago. There is no webhook yet.

## What we store

`Partner.payout = { method, display, beneficiaryName, status, failureReason?, linkedAccountId, settlementAccountId?, updatedAt, lastCheckedAt }`.

Never stored: the full account number, the full UPI ID, PAN. The details go to Razorpay once
and are dropped. `Partner.razorpayAccountId` is set by the server from `linkedAccountId`, so
checkout, order assignment and pay links keep sending Route transfers to it. Partners cannot
set it (`/api/partner/profile` ignores it). Admins see the payout and the account id read-only
in the Shops table and keep an "Advanced: override account" dialog (`PATCH /api/admin/partners/[id]`).

**Logs**: the pino logger redacts `accountNumber`, `account_number`, `confirmAccountNumber`,
`vpa`, `ifsc`, `ifsc_code`, `pan`, `bank_account`, `settlement_accounts` at the top level and
two levels deep (`REDACT_PATHS`), and error tracking (`src/lib/errorTracking/scrub.ts`) scrubs
the same keys. The register and payout routes never log request bodies.

## Gating (`payout_required`)

- **Going online** (`POST /api/partner/profile { isOnline:true }`): a shop that is offline and
  has no active/pending payout (and no admin-set account) gets
  `409 { code:'payout_required' }`. Shops with Cash on Pickup enabled are exempt. Shops that
  are already online are not switched off.
- **Prepaid checkout** (`src/lib/payments/checkout.ts`): with `RAZORPAY_ROUTE_ENABLED=1`, an
  online-payment order for a shop without a payout destination fails with
  `409 { code:'payout_required' }`. Cash on Pickup orders are not affected. With Route off the
  platform keeps the whole payment, so nothing is checked.
- A `failed` payout counts as no payout.

## What partners see

Website dashboard: a **Payouts** card (UPI ID / Bank account toggle, masked account and status:
Active, Checking, Failed with the reason). The apply form registers through the same endpoint.
The partner app uses the API above.

## Razorpay dashboard setup (owner)

1. Enable **Route** on the Razorpay account (Settings → Route, or ask Razorpay support).
   Without it every save answers 503 `payouts_unavailable`.
2. For **UPI settlements** ask Razorpay to enable VPA settlement for linked accounts. This needs
   **live keys**: test mode supports only `bank_account`.
3. Use live `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` in production and set
   `RAZORPAY_ROUTE_ENABLED=1` once Route works, so payments carry transfers.

## Failure modes

- Route off / bad keys → 503; the shop can still use Cash on Pickup and an admin can set an account by hand.
- Razorpay rejects details → 422 with the reason; nothing is saved.
- Bank verification fails later → the lazy refresh marks the payout `failed`; the shop is asked to enter it again and prepaid checkout stops for it.
- Razorpay timeout → 503; a retry with the same details reuses the idempotency key.
