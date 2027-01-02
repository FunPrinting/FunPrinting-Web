# Payments

Customers pay through **Razorpay Payment Links**: the server creates a link for an exact amount, the browser is redirected to Razorpay's hosted page, and Razorpay sends the customer back to the site. No amount is ever taken from the browser.

Code: `src/lib/payments/`. Models: `Payment`, `WebhookEvent`, and the payment fields on `Order`.

## Flow

```
upload-file ──► receipt (signed: url, pages, mime)
     │
POST /api/checkout ──► Order (pending_payment) + Payment (created) + Razorpay Payment Link
     │                                     │
     ▼                                     ▼
browser → Razorpay hosted page ─ pays ─► GET /api/payments/callback ──► /payment/status/<ref>
                                   └───► POST /api/payments/webhook (payment_link.paid)
                                         daily cron /api/cron/reconcile-payments
                                                    │
                                     settlePaid() → runFulfilment()
```

1. **Upload.** `/api/upload-file` counts pages on the server (PDF exact; images 1; Word converted to PDF with Cloudmersive, or LibreOffice locally) and returns a signed **upload receipt**. Receipts are tied to the user and valid for 24 hours. If a Word file can't be converted, its count is only an estimate and checkout asks for a PDF instead.
2. **Checkout.** `POST /api/checkout` verifies the receipts, loads the chosen partner (must be approved) and the pricing settings, computes the delivery charge, and prices the order with `quotePrintOrder()`. It creates the order (`pending_payment`), a `Payment` record and the Payment Link, and returns `paymentUrl`. The order page shows the server's breakdown if it differs from the on-screen estimate, then redirects.
3. **Paid.** Three paths can report the payment; whichever comes first settles it and the others become no-ops:
   - the **callback** (customer redirected back): signature checked, link fetched from Razorpay to confirm;
   - the **webhook** `payment_link.paid`: signature checked, duplicates skipped by event id;
   - the **reconcile** job and the status page, which ask Razorpay directly when the webhook is late.
4. **Fulfilment** (`runFulfilment`), each step once, recorded in `Payment.fulfilment`. A 90-second lease (`fulfilment.lockedUntil`) lets only one run proceed, so concurrent callback/webhook/status-page runs can't dispatch twice. If the order turns out to be paid by a different attempt, the remaining steps are skipped and the payment is flagged for a refund. Steps:
   print orders: mark the order paid → create the print job for the chosen shop (docs/PRINT_JOBS.md) → invoice email → admin email. Template purchases: creator earning. A failed step is retried when the customer opens the status page and by the reconcile job, up to 5 times, then the payment is flagged `needsReview`.
5. **Status page** `/payment/status/<ref>` shows paid / waiting / expired / refunded. For templates it continues to document generation with the form data stored at checkout.

## Prices

All amounts are integer **paise**.

| Part | Rule |
|---|---|
| Price (every order is printed by a partner shop) | per file: (colour pages × colour price + B&W pages × B&W price) × 2 for A3 × 1.5 for double-sided × copies, + binding × copies; rounded up to the rupee |
| Mixed colour | pages marked colour are colour; **every other page is B&W** |
| Delivery | `src/lib/delivery/rates.ts` (Shiprocket, or ₹26 per 500 g estimate), same function as `/api/delivery/rate` |
| Processing fee | 3% of the subtotal, shown to the customer |
| First-order discount | signed-in first paid order: 10% of the printing, max ₹30, platform-funded (see below) |
| Partner share | 90% of the subtotal (before any discount) as a Route transfer, `on_hold` until the partner marks the job printed (only with `RAZORPAY_ROUTE_ENABLED=1`) |
| Template | template price + 3%; creator gets (100 − commission)% of the price |

## Guest checkout

Paying online does not need an account. `POST /api/checkout` signed out takes the same body with `guest: { name, phone, email? }` instead of `customerInfo` (name 2–80 characters; Indian mobile, 10 digits starting 6–9, `+91`/spaces accepted; no OTP). Guests are rate limited by IP (`orderCreationRateLimit`).

- **Cash on Pickup, order chat, paid and saved templates need sign-in.** A guest `paymentMethod: 'cod'` gets 401 `sign_in_required`.
- **Uploads**: signed-out uploads (`/api/upload-file`) get receipts for this browser's guest id (httpOnly cookie `fp_guest`, set by `POST /api/guest/session`). A signed-in checkout also accepts this browser's guest receipts, so files added before signing in still count.
- **Stored**: `Order.guest: true`, `Order.guestAccess { name, phone, email, tokenHash, pickupCode }`, `contactEmail`; `Payment.guest`, `guestContact`, `guestTokenHash`. The owner email is a non-mailbox address (`guest-…@guest.funprinting.invalid`), so no account matches a guest order by email until it is linked.
- **Private link**: 32 random bytes (base64url) returned once as `guestToken` / `guestOrderUrl` = `/orders/<id>?t=<token>`; only its SHA-256 is stored. `GET /api/orders/[id]` and `GET /api/payments/[ref]` accept it in `x-guest-token` (or `?t=`), compared in constant time; a wrong token is 404. The order page moves the token from the address bar into `localStorage` (`fp.guestOrders`, max 20: `{ id, token, createdAt }`). A double click returns the same order with a fresh token.
- **After paying** the status page finds the token on the device and goes to the private link (status and the 4-digit pickup code). If an email was given, the receipt email has the link and the pickup code: the token is kept sealed (AES-256-GCM, key from `NEXTAUTH_SECRET`) only until that email is sent.
- **Shop**: the partner order view has `guestPickup { name, phone, code, hint }`; the shop checks the pickup code first, the name as a backup. The guest's email and the token hash never go to the shop.
- **Linking later**: on sign-in (NextAuth `jwt`) and on `/my-orders`, guest orders whose email equals the account's **verified** email are attached (`userId`, owner email). Phones are not verified, so they are never used for linking. `/my-orders` also posts the device's tokens once: `POST /api/orders/claim { tokens: [{ id, token }] }` → `{ claimed: [orderId] }` (idempotent).

## First-order sign-in discount

Offered on the web order page (`POST /api/checkout` signed in); not for COD, templates or chat orders. Eligible: a verified email (email code or Google), no earlier paid order (paid, completed or refunded all count), the account's phone (if any) not used for a discounted order, no earlier claim.

- **Amount**: `percent = 100 − PARTNER_SHARE_PERCENT` (10%) of the **printing** subtotal (delivery excluded), rounded to paise, capped at **₹30**, and clamped so the platform share is never negative. The fee is 3% of the discounted subtotal. The partner share stays on the full printing amount, so the platform pays for the discount.
- **Example**: ₹100 printing, pickup → discount ₹10 → subtotal ₹90 → fee ₹2.70 → **₹92.70** (guest: ₹103.00). Shop share ₹90 (unchanged), platform share ₹0. ₹500 printing → ₹30 (cap) → ₹470 + ₹14.10 = ₹484.10.
- **Once only**: a conditional update of `User.firstOrderDiscount` (`claimedAt` must not exist) at checkout, so parallel checkouts can't both get it. Released when the link expires or is cancelled unpaid, link creation fails, or the order is cancelled; kept after payment (`paidAt`) and after a refund. A retry from My orders after a release takes it again if still free, or charges full price.
- **Recorded**: `Payment.discount` / `Order.discount { kind: 'first_order', amountPaise, percent }`, `Payment.amounts.discount`, `Order.pricing.discount` (rupees). `orderPartnerShare()` adds the discount back.
- **Quote**: `GET /api/checkout/quote?printing=<paise>&delivery=<paise>&deliveryByShop=0|1&paymentMethod=online|cod` → `{ guest: { subtotal, fee, total }, signedIn: { subtotal, fee, total, discountPaise, percent, capped, eligible: true | false | 'if_new', reason? }, signedInUser }`. Informational; checkout always recomputes and the client never sends a discount.
- **Badge** (`discountBadge`): "10% off" while the saving is under ₹10, else "Save ₹x"; "Save ₹30" when capped.

## Paid templates

Every generator (`generate-fill-pdf` and any other) calls `checkTemplateAccess()`: a paid template needs a paid purchase by the signed-in user (`paymentRef`), allows 5 generations per purchase, and uses the form data stored at checkout. Paid templates are paid for before the document is generated.

## Statuses

`Payment.status`: `created` → `paid` | `expired` | `cancelled`; `paid` → `partially_refunded` | `refunded`. A link paid in the last moment before it expired still settles.

`Order`: `pending_payment` → `paid` (then fulfilment statuses). Unpaid orders stay payable from **My Orders → Complete Payment** (a new link for the stored amount) and are cancelled after 24 hours. When an order is paid, its other open links are cancelled. Cancelling an unpaid order closes its open links first; it is kept as `cancelled` rather than deleted.

Idempotency: each checkout request carries a key; the order is saved with it under a unique index, so a double click or a retry returns the same order and link.

## Refunds

`POST /api/admin/payments/<ref>/refund` `{ reason, amountPaise? }` starts a refund; a full refund also reverses the partner transfer. The order becomes `refunded` when Razorpay confirms with `refund.processed` (or the reconcile job finds it processed). A refunded template sale cancels the creator's pending earning, and a refunded payment never releases a partner transfer.

## Reconcile job

`/api/cron/reconcile-payments` (daily on Vercel Hobby; admins can run it from the dashboard): settles links still open after 10 minutes, retries unfinished fulfilment, recovers old Standard Checkout payments whose webhook was missed, applies refunds the webhook missed, releases held partner transfers for printed orders, and cancels orders unpaid for 24 hours. Phase 3 moves the time-critical parts to QStash.

## Setup

1. Razorpay Dashboard → **Accounts & Settings → API Keys**: generate keys (test mode first).
2. **Webhooks → Add New Webhook**: URL `https://<site>/api/payments/webhook`, a secret you generate, events `payment_link.paid`, `payment_link.expired`, `payment_link.cancelled`, `refund.processed`, `refund.failed`, `transfer.processed`, and `payment.captured` (only needed while old Standard Checkout payments may still arrive). Test-mode OTP: `754081`.
3. Env: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `APP_BASE_URL` (production), `RAZORPAY_ROUTE_ENABLED=1` once Route is active.
4. Vercel preview deployments with Deployment Protection need a protection bypass for the webhook URL, or protection turned off for previews.

The old URL `/api/webhooks/razorpay` still works and runs the same handler.

## When something looks wrong

| Symptom | Where to look |
|---|---|
| Customer paid, order still unpaid | Admin → "Refresh Orders & Check Payments" (runs reconcile), or `POST /api/admin/check-razorpay-order {orderId}` |
| Paid but not printed / no invoice | `Payment.fulfilment` (`lastError`, `attempts`); `/admin/errors` |
| `needsReview` set | amount mismatch, second payment for the same order, refund failed, or fulfilment failing 5 times |
| Webhook failing | Razorpay Dashboard → Webhooks → delivery log; `WebhookEvent` (`status: failed`, `error`) |
