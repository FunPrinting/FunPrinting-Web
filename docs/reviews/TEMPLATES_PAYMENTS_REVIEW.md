# Review: paid templates and creator earnings

Branch `review/tpl-c`. Scope: buying a paid template (checkout, Razorpay settlement, refunds,
access gate) and creator earnings (creation, totals, admin payouts, who can read them).

Files read in full: `src/app/api/checkout/template/route.ts`, `src/lib/payments/templateCheckout.ts`,
`src/lib/payments/templateAccess.ts`, `src/lib/payments/{links,fulfil,refunds,webhooks,legacy,money}.ts`,
`src/app/api/payments/{webhook,callback,[ref]}/route.ts`, `src/app/api/webhooks/razorpay/route.ts`,
`src/models/CreatorEarning.ts`, `src/app/api/templates/[id]/earnings/route.ts`,
`src/app/api/admin/creator-earnings/route.ts`, `src/app/api/admin/creator-earnings/process/route.ts`,
`src/app/admin/creator-earnings/page.tsx`, `src/app/api/templates/my-templates/route.ts`,
`src/app/my-templates/page.tsx`, `src/lib/razorpayPayouts.ts`.

Tests added:
- `src/app/api/admin/creator-earnings/__tests__/earnings.integration.test.ts` (new; RazorpayX mocked)
- `src/lib/payments/__tests__/flow.integration.test.ts` ("template purchase": two new cases)

Each fixed bug had a failing test before the fix.

## Findings

| # | Severity | Where | Issue | Status |
|---|---|---|---|---|
| 1 | High | `src/app/api/admin/creator-earnings/process/route.ts` (single: old L82-105; batch: old L42-49) | Status was read, then the payout started, with no atomic claim. Two clicks, or a click during a batch run, or two batch runs, paid the same earning twice. | Fixed: `claim()` moves `pending/failed → processing` in one `findOneAndUpdate`; only the winner pays. Tests: "two simultaneous process clicks…", "two simultaneous batch runs…" |
| 2 | High | same file, old L91-105 | Single "process" only refused `paid` and `processing`, so an earning **cancelled by a refund** was paid out. | Fixed (claim only from `pending`/`failed`). Test: "never pays out an earning cancelled by a refund" |
| 3 | Medium | same file, old L19-38 | "Mark as paid" had no status check: a cancelled (refunded) earning could be marked paid, and marking an already-paid one again overwrote its transaction id. | Fixed: conditional update from `pending`/`failed` only; transaction id capped at 100 chars. Test: "mark as paid only applies to an earning still owed" |
| 4 | Medium | same file, old L162-176 | Without `RAZORPAYX_ACCOUNT_NUMBER`, "process" (single or batch) set the earning to **paid** with note "Manual payout required". No money moved, but the earning showed as paid and dropped out of "Still to pay". | Fixed: returns 400 "Automatic payouts are not set up…" and changes nothing; the admin page already uses "mark as paid". Test: "without RazorpayX…" |
| 5 | Medium | `src/lib/payments/refunds.ts:137-146` | A refund processed after the creator earning was already `paid`/`processing` only cancelled `pending` earnings and did nothing else. The platform lost the creator share with no record. | Fixed: payment is flagged `needsReview` (shown in admin) naming the earning. Test: "a refund after the creator was already paid out is flagged for review" |
| 6 | Low | `src/lib/payments/fulfil.ts:226-231` | If fulfilment ran after a partial refund (e.g. the first run failed, then an admin refunded), a `pending` earning was created for a sale whose refund had already cancelled earnings. | Fixed: no earning when `amountRefunded > 0`. Test: "no creator earning is created for a sale refunded before fulfilment ran" |
| 7 | Low | `src/app/api/admin/creator-earnings/route.ts:53`, `src/app/api/templates/[id]/earnings/route.ts:42` | Totals ("All earnings", "Kept by Fun Printing", creator "Total") included cancelled (refunded) earnings. Both pages had no label for `cancelled` (blank badge). | Fixed: totals skip `cancelled`; labels added (`page.tsx` files). Test: "admin and creator totals leave out earnings cancelled by a refund" |
| 8 | High (dormant) | `src/lib/razorpayPayouts.ts:82, 214` | The `razorpay` Node SDK has no `contacts` or `payouts` resources (`node_modules/razorpay/dist/resources/`), so `createContact` always throws and every RazorpayX payout fails ("Failed to create contact"). No money moves, so it fails safe. If it is rewritten against the HTTP API, it must send `X-Payout-Idempotency` (e.g. `earning_<id>`); `reference_id` alone does not stop duplicates. Retrying a `failed` earning after an ambiguous error (timeout after Razorpay accepted the payout) could then pay twice. | Not fixed: out of scope (payout client). Fix #1 already prevents concurrent double payouts. |
| 9 | Low | `src/lib/payments/fulfil.ts:66-69` | When `amountPaid !== amounts.total`, the payment is flagged but still fulfilled: buyer access and the creator earning (computed from the full price) are granted. Links are created with `accept_partial: false` (`razorpayApi.ts:88`), so this should not happen in practice. | Not fixed: defence in depth only; the flag already surfaces it. |
| 10 | Low | `src/lib/payments/links.ts:51-73` via `templateCheckout.ts:35` | The idempotency key is not bound to the template: reusing a key with another `templateId` returns the open link for the first template. The buyer pays for and gets the first template; no money is lost. | Not fixed: client keys are per attempt; note for a later change. |
| 11 | Low | `src/lib/payments/templateCheckout.ts:38-58` | A creator can buy their own template and is credited a creator earning for it. They pay 100% + 3% fee and get back (100 − commission)%, so there is no profit, but it inflates sales counts. Also any user who knows the id of a **private** paid template can buy and generate it (no `isPublic`/owner check here or in `generate-fill-pdf`). | Resolved (`feat/template-policies`): the creator (and admins) generate free with no purchase or earning; creator checkout is refused (409 `own_template`); a private template is 404 for anyone else at checkout and generation. |
| 12 | Low | `src/lib/payments/refunds.ts:137-140` | A **partial** refund (status `partially_refunded`, buyer keeps access per `templateAccess.ts:53`) cancels the whole creator earning. It errs in the platform's favour. | Resolved (`feat/template-policies`): a partial refund lowers a pending/failed earning pro rata from `originalAmount` (paise math); a paid-out one is flagged with the amount to recover. Full refunds also cancel `failed` earnings now. |
| 13 | Low | `src/app/api/payments/[ref]/route.ts:91` | `formData` is returned only for `status === 'paid'`, while access is also allowed for `partially_refunded`; after a goodwill refund, the status page can't continue generation. | Not fixed: outside the earnings scope and harmless for money. |
| 14 | Info | `src/app/api/admin/creator-earnings/route.ts:16-17, 53` | `limit`/`skip` are unbounded `parseInt` values (NaN on bad input). The summary loads every earning into memory. | Not fixed: admin only; performance. |
| 15 | Info | `src/app/api/admin/creator-earnings/route.ts:27`, `admin/creator-earnings/page.tsx:123-124` | Full UPI id and bank account number go to the admin UI. Admin-only (`requireAdmin`) and needed for manual payouts. | OK as is |
| 16 | Info | `src/app/api/templates/create/route.ts:299-301` | Creator UPI/bank details are copied onto each `DynamicTemplate` (`creatorUpiId`, `creatorBankDetails`). No API returns them (all template APIs map fields explicitly), but the copy goes stale and holds extra copies of bank data; account deletion should cover it. | Not fixed: out of scope. Recommend removing the copy. |

## Checked and correct

- **Server-side price**: `createTemplateCheckout` reads `price` from `DynamicTemplate`; the body has only `idempotencyKey`, `templateId` and `formData`. Rupees → paise via `rupeesToPaise`; all stored amounts are integer paise; `assertChargeable` enforces ₹1 to ₹1,00,000.
- **Split math**: `creatorShare = round(subtotal × (100 − commission)%)`, `platformShare = subtotal − creatorShare` (integers, so no float drift). The processing fee stays with the platform. Commission is validated 0-50 (`api/admin/pricing/route.ts:42`). The earning is stored in rupees as `paise/100`.
- **Signatures**: the webhook checks the HMAC of the raw body and refuses to run without a secret. The callback checks the payment link signature, then re-fetches the link from Razorpay and checks `reference_id`.
- **Binding and replay**: settlement matches by Razorpay `paymentLinkId` (from signed data). `razorpay.paymentId` is unique on `Payment`, and `settlePaid` sets it only once (`$exists: false`). A second payment id is flagged, not applied. Access requires `referenceId + templateId + userEmail + paid status`, so a purchase can't be used for another template or user.
- **Double crediting**: the fulfilment lease plus the `CreatorEarning.orderId` unique index (`template_<referenceId>`) plus the `exists` check give one earning per payment, even across webhook retries, callback and reconcile.
- **Failed/expired payments**: no earning (fulfilment runs only for `paid`/`partially_refunded`). A full refund before fulfilment means fulfilment never runs.
- **Earnings read access**: `GET /api/templates/[id]/earnings` filters by `creatorUserId` of the signed-in user, so there is no IDOR via template id (test: "a creator only sees their own earnings"). Admin endpoints use `requireAdmin` (test: 401/403).
- **Payout details**: `my-templates`, `templates`, `templates/[id]` and admin template list return explicit fields; no `upiId`/`bankDetails`.

## Commits

- `fix(templates): claim creator earnings atomically before paying out` (#1-#4)
- `fix(templates): leave refunded (cancelled) earnings out of earning totals` (#7)
- `fix(templates): flag refunds of already paid-out sales; no earning after a refund` (#5, #6)

## Follow-ups outside this scope

- `src/lib/razorpayPayouts.ts`: rewrite against the RazorpayX HTTP API with `X-Payout-Idempotency` (#8).
- ~~Product decisions: #11 (owner purchase, private templates), #12 (partial refunds).~~ Done in `feat/template-policies`, see `docs/TEMPLATES.md`.
- `src/app/api/payments/[ref]/route.ts:91`: return `formData` for `partially_refunded` too (#13).
- Remove `creatorUpiId`/`creatorBankDetails` from `DynamicTemplate` (#16).
- An earning stuck in `processing` (e.g. the process crashed mid-payout) can't be marked paid or retried from the UI. It needs a manual DB fix after checking RazorpayX.
