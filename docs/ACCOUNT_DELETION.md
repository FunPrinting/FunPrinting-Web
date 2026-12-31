# Account and shop deletion

Users can delete their whole account, and shop owners can delete just their shop, from the
website and the apps. This follows Google Play's account deletion policy: there is an in-app
path, and a public page (`/account/delete`, no sign-in) explains how to delete and what is kept.

Code: `src/lib/accountDeletion.ts`, routes `src/app/api/account/delete/route.ts` and
`src/app/api/partner/delete/route.ts`. Tests: `src/app/api/account/delete/__tests__/delete.integration.test.ts`.

## API

Errors always have the shape `{ success: false, code, error }` (`error` is a message to show).
Responses are `Cache-Control: no-store`.

### `POST /api/account/delete`

Deletes the signed-in user's whole account.

- Auth: website session (NextAuth cookie), customer app `Authorization: Bearer <customer_access>`,
  or partner app `Authorization: Bearer <partner token>` (owner or team member, also for a shop
  that is inactive or waiting for approval).
- Body: `{ "confirm": "DELETE" }` (exact, upper case).
- `200 { "success": true }`. The client signs out (web: `signOut({ callbackUrl: '/' })`; apps:
  drop their tokens, which no longer work).
- Errors:
  - `400 confirm_required`: `confirm` is not exactly `DELETE`.
  - `401 unauthorized`: not signed in, or the token is invalid or its device signed out.
  - `409 orders_in_progress`: the user has paid orders not yet finished (status `paid`,
    `processing`, `printing`, `printed`, `ready_for_pickup` or `dispatched`), or owns a shop with
    orders in progress (see below). The message says what to finish first.
  - `429 rate_limited`: more than 5 deletion requests per user per hour (`retryAfter` seconds).
  - `426 upgrade_required` for a partner app below the minimum version (as for every partner call).
- A shop the user owns is deleted too (as `POST /api/partner/delete`). If the user is on a
  shop's team, their email is removed from that team.

### `POST /api/partner/delete`

Deletes only the shop; the user account stays as a normal customer account.

- Auth: partner app bearer or the website session (`resolvePartnerRequest`, `allowInactive`).
- Owner only: `403 owner_only` for team members (they leave with `DELETE /api/partner/team`).
- Body: `{ "confirm": "<current shop name>" }`, compared trimmed and case-insensitive with
  `Partner.businessName`. Otherwise `400 confirm_mismatch`.
- `409 orders_in_progress`: the shop has orders with status `pending_cod_approval`, `paid`,
  `processing`, `printing`, `printed`, `ready_for_pickup` or `dispatched`.
- `200 { "success": true }`. Every partner device of the shop (owner and team) is signed out:
  the next partner API call answers 401 and the refresh token is refused, so the app must sign out.
- `401`, `404` (no shop), `426`, `429 rate_limited` as above.

## Order of work

So a crash midway never leaves a half-usable account, and running it again finishes the job
(every step is idempotent):

1. Checks (orders in progress) before anything changes.
2. Sign out: every customer app device and every partner app device of the user is revoked
   (push tokens are cleared with it).
3. Mark deleted: `User.isActive = false` (and password, phone, UPI and bank details removed). A
   website session of an inactive or missing user ends on its next request (`jwt` callback in
   `src/lib/auth.ts`).
4. Shop: deleted (below) if the user owns one; the email is pulled from any team.
5. Clean up: orders, print jobs and payments anonymised; chats, templates, devices, codes deleted.
6. The `User` document is deleted last.
7. Best effort, after the deletion: uploaded files of finished orders are removed from Cloudinary.
   Errors and timeouts (8 s) are logged and never block or fail the deletion.

Logs carry ids only (`userId`, `partnerId`), never emails.

Shop deletion: devices are revoked first, then one write to the Partner document deactivates and
unlinks it, then the shops and devices are cleaned up.

## What is deleted

| Data | Where |
| --- | --- |
| Account: name, email, phone, password, picture, favourites | `User` document deleted |
| Creator payout data (`upiId`, `bankDetails`) | removed with the User |
| App sessions, refresh tokens, push tokens | `CustomerDevice` and `PartnerDevice` (of the user) revoked, then deleted; their `PushTicket` rows deleted |
| Sign-in codes | `CustomerAuthCode`, `DeviceAuthCode` (by user), `VerificationToken` (by email), email OTPs in Redis (`clearOtps`) |
| Chats where the user is the customer | `Conversation` (by customer email), its `ChatMessage`s and `OrderDraft`s deleted |
| Personal templates | `DynamicTemplate` with `createdByType: 'user'` created by the user (public ones too; orders keep the template name) |
| Uploaded files of finished orders | Cloudinary assets of orders that are completed, delivered, cancelled, refunded or unpaid (best effort; other storage providers are not cleaned) |
| Error reports link | `ErrorGroup.userId` unset |

Chats are deleted rather than anonymised: deletion is only possible when no order is in
progress, so the shop has no open order that needs the conversation.

## What is kept (anonymised)

Orders, invoices and payments are kept for tax and accounting: Indian GST law requires records
for 72 months (6 years).

- `Order`: amounts, pricing, dates, items, print options, shop (`partnerId`, `shopId`), status
  and city/state of delivery are kept. Changed: `customerInfo.name = "Deleted user"`,
  `customerInfo.phone = "0000000000"` (the field is required), `customerInfo.email =
  deleted-<random>@deleted.invalid` (one random value per deleted account; `.invalid` never
  receives mail or matches a sign-in), `deletedUser: true`. Removed: `userId`, `contactEmail`,
  form data, chat link, dispatch OTP, delivery street/flat/landmark/pin code/map pin, recipient
  name and phone, handover code.
- Unpaid orders (`pending_payment`, `pending_cod_approval`) are also set to `cancelled`, so no
  shop acts on them.
- `PrintJob` of those orders: customer name replaced, phone/email and delivery address removed.
- `Payment`: `userEmail` replaced with the same placeholder, `userId` and template form data
  removed. Amounts and Razorpay ids stay.
- `CreatorEarning` records stay (ids and amounts only).

## Shop deletion

The `Partner` document is anonymised, not deleted, because orders, payments and conversations
reference its id and show its business name.

- Set: `isActive: false`, `isOnline: false`, `deletedAt`, `userId: "deleted:<partnerId>"`,
  `phoneNumbers: []`, `address: {}`, `deliveryPoints: []`.
- Removed: `pendingApproval`, `team`, `ownerName`, `payout` (masked UPI/bank, beneficiary name),
  `location`, AI assistant FAQ notes.
- Kept: `businessName` (shown on past orders), prices and service settings, `earnings`, and
  `razorpayAccountId` (a Razorpay Route account id, no personal data, needed to reconcile past
  transfers and refunds).
- Every `Shop` of the partner: `isActive: false`, phone removed. `/api/shops/[code]` and `/s/<code>`
  answer not found, and the shops are not recreated (the lazy shop 1 fallback only runs when a
  partner has no shop at all).
- Partner devices revoked (websocket disconnected) and deleted, with their push tokens;
  `DeviceAuthCode`s of the shop deleted.
- Nearby search, catalog, slots and checkout only use `isActive: true` partners, so the shop disappears.
- Final: `userId` no longer points at anyone, so no owner or member can sign in to it and nothing
  can reactivate it. The admin PATCH refuses it (`409`), and the admin partners list shows it as
  "Deleted" without the Approve button.
- `Partner.userId` is unique; `deleted:<partnerId>` frees it, so the same user can register a
  new shop. Code that loads the owner from `Partner.userId` only does so for active shops, or
  catches the cast error (`teamView`).
- Conversations of the shop's customers are kept: they belong to the customers too.

## Not covered

- Other storage providers (R2, Oracle) are not cleaned of order files.
- The in-memory password reset store is not cleared (tokens expire within the hour).
- If cleanup crashes after step 3, the account stays inactive (cannot sign in) until the
  deletion is run again by support (`deleteAccount(userId)` is idempotent).
