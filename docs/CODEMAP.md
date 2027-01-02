# Code map

Where things live, how requests are protected, and which rebuild phase changes each area. Update this file in the same PR as any route, model or service change.

Related repos: `funprinting-wss` (Socket.IO notifier), `partner-desktop` (Electron print client), `partner-mobile` (Expo companion app).

## Request path

```
browser / partner app
  → src/app/**/route.ts     validate input, check auth (src/lib/authz.ts), call lib code
  → src/lib/*                business logic, external APIs (Razorpay, Shiprocket, mail, storage)
  → src/models/*             mongoose models
  → src/lib/wssClient.ts     signed HTTP call → funprinting-wss → partner device room
```

Rules for new code:
- Server-only modules start with `import 'server-only'` so they can't be bundled into client components.
- Read config through `getServerEnv()` (`src/lib/env.ts`). It lists every missing variable in one error.
- Log with `withRequestLogger(req)` (`src/lib/logger.ts`). Log ids, never whole orders, request bodies, emails or phone numbers.
- Every handler checks auth first, using one of the guards below.
- Errors and warnings are stored automatically (console, logger, uncaught, browser). See `docs/ERROR_TRACKING.md`; review them at `/admin/errors`.

## Auth guards (`src/lib/authz.ts`, `src/lib/cronAuth.ts`)

| Guard | Who passes | Failure |
|---|---|---|
| `requireUser()` | Any signed-in NextAuth session, or a customer app bearer (`customer_access`, device not signed out) | 401 |
| `requireAdmin()` | Session with `role: admin`, or email in `ADMIN_EMAILS` / `ADMIN_EMAIL` | 401 / 403 |
| `canAccessOrder(user, order)` | Admin, or `order.customerInfo.email` matches the session | caller returns 404 |
| `requirePartnerToken(req)` | `Authorization: Bearer`: device access token (`PARTNER_JWT_SECRET`, 15 min, has `did`) or legacy app token (`NEXTAUTH_SECRET`) | 401 |
| `resolvePartnerRequest(req)` | Partner token (device must not be signed out), or the web session; loads the `Partner` and requires `isActive` unless `allowInactive` | 401 / 403 / 404 |
| `requireCronSecret(req)` | `Authorization: Bearer $CRON_SECRET` (Vercel Cron) or `x-cron-secret` | 401, also when unset |
| `templateAuth` (`src/lib/templateAuth.ts`) | Session-based template ownership checks | 401 / 403 |

## API routes by domain

"public" means no auth on purpose, or not yet (see the phase column).

### Payments and orders
| Route | Methods | Guard | Notes | Changes in |
|---|---|---|---|---|
| `/api/upload-file` | POST | user | Stores the file, counts pages on the server, returns a signed upload receipt | |
| `/api/checkout` | POST | user | Prices the order from receipts + server data; creates Order, Payment and a Razorpay Payment Link | |
| `/api/checkout/template` | POST | user | Paid template purchase (price from the template) | |
| `/api/orders/[id]/pay` | POST | user + owner | Pay an unpaid order: reuses the open link or creates a new attempt | |
| `/api/payments/callback` | GET | Razorpay signature | Customer returns from Razorpay; settles and redirects to `/payment/status/<ref>` | |
| `/api/payments/webhook` (+ legacy `/api/webhooks/razorpay`) | POST | webhook signature | `payment_link.*`, `refund.*`, `transfer.processed`, legacy `payment.captured` | |
| `/api/payments/[ref]` | GET | owner / admin | Status for the status page; asks Razorpay if the webhook is late | |
| `/api/cron/reconcile-payments` | GET | cron secret | Settles missed links, retries fulfilment, cancels 24 h unpaid orders | Phase 3: QStash |
| `/api/admin/check-pending-payments`, `check-razorpay-order` | POST | admin | Run reconcile / re-check one payment | |
| `/api/admin/payments/[ref]/refund` | POST | admin | Start a refund | Phase 3: automatic refunds on timeout |
| `/api/cron/cleanup-files`, `send-payment-reminders` | GET | cron secret | | |
| `/api/orders` | GET | user | Signed-in user's orders (`?email=` admin only) | |
| `/api/orders/[id]` | GET, DELETE | user + owner | | |
| `/api/orders/[id]/track` | GET | public | Shiprocket tracking by order id | Phase 3: owner check |
| `/api/pricing`, `/api/partners/nearby` | GET | public | Read-only data for the order page (nearby shops: public fields only). `nearby` returns `partners` (as before, each with `shops`), a flat `shops` list (one per shop: `partnerId`, `shopId`, `code`, `location`, `distance`, effective `services`, `pricingSummary`) and `deliveryPoints`; filters apply to each shop's effective services | |
| `/api/shops/[code]` | GET | public, CDN 60 s | A shop from its QR link: `{ shop: { id, code, name, address, location, openHours, partnerId, businessName }, products }` (`catalogForShop`); 404 for unknown/deactivated shops | |
| `/.well-known/assetlinks.json`, `/.well-known/apple-app-site-association` | GET | public | App Links / Universal Links for `/s/*` and `/orders/*` (`src/lib/shops/appLinks.ts`; env `ANDROID_*`, `APPLE_TEAM_ID`, `IOS_BUNDLE_ID`); middleware never redirects them | |
| `/api/delivery/options` | GET | public, rate-limited | Pickup / shop delivery / courier options for one shop and address (docs/DELIVERY.md) | |
| `/api/partner/orders/[orderId]/ship` | POST | partner | Shop books the courier pickup after printing | |
| `/api/webhooks/courier-updates` | POST | `x-api-key` = `SHIPROCKET_WEBHOOK_TOKEN` | Shiprocket tracking; marks courier orders delivered | |

### Chat and chat orders
| Route | Methods | Guard | Notes | Changes in |
|---|---|---|---|---|
| `/api/chat/conversations` | GET, POST | customer session / partner | List (with `draftSummary`) or open a chat; new chats only with active shops, limited per user | |
| `/api/chat/conversations/[id]/messages` | GET, POST | participant | GET: newest page ascending + `hasOlder`; `before`/`after` (+ `beforeId`/`afterId`) cursors; the chat order `draft` when its version changed (`?draftVersion=`). POST: rate-limited per sender and per chat | |
| `/api/chat/conversations/[id]/ai` | POST | partner | Pause / resume ("Hand back to assistant") / clear escalation | |
| `/api/chat/order` | POST | user (`requireUser`) | Open the order chat for `{ shopCode }` or `{ partnerId, shopId? }`; without a shop returns the assistant's greeting asking for one | |
| `/api/chat/order/[conversationId]/events` | POST | user, own chat (404 otherwise) | Taps (client events only), text (rules → Gemini fallback → support assistant), files and photo sheets (upload receipts), home delivery address; returns the new messages and draft | |

### Print jobs (docs/PRINT_JOBS.md)
| Route | Methods | Guard | Notes |
|---|---|---|---|
| `/api/partner/v1/jobs` | GET | partner + `x-device-id` | The partner's jobs (devices pull), every shop; each job has `shopId` and `shopName` (null on older jobs) |
| `/api/partner/v1/jobs/claim` | POST | partner device | Take the oldest queued job this device may print (shop routing below) |
| `/api/partner/v1/jobs/[jobId]` | POST | partner (device for claim/report) | accept, reject, claim, report printing/printed/failed/release |
| `/api/jobs/deadline` | POST | QStash signature | Accept deadline (notify customer) / 24 h refund |
| `/api/orders/[id]/choose` | GET, POST | email token or order owner | Shop late: refund now or keep waiting |
| `/api/admin/orders/[id]/job` | GET, POST | admin | Job + history; resend, cancel (refund) |

**Shop routing.** A partner has one or more shops (`Shop`). Checkout stores `Order.shopId` (and `deliveryOption.shopId`): the `delivery.shopId` the customer chose (must be an active shop of `delivery.partnerId`), or the partner's only active shop; options are checked against that shop's effective services. `createJobForOrder` copies it to `PrintJob.shopId`. `claimJob` (`deviceShopFilter`): a device with a `shopId` claims jobs of its shop and jobs without a shop; a device without a shop claims jobs without a shop, and every job while its partner has only one active shop (apps from before shops). Delivery-point orders of multi-shop partners have no shop, so any device prints them.

### Partners
| Route | Methods | Guard | Notes | Changes in |
|---|---|---|---|---|
| `/api/partner/device-auth/code` | POST | session (approved partner) | One-time sign-in code for an app (PKCE), see docs/PARTNER_AUTH.md | |
| `/api/partner/device-auth/token` | POST | code + verifier, or refresh token | 15-min access token + rotating 30-day refresh token | |
| `/api/customer/device-auth/code` | POST | session | Customer app one-time sign-in code (PKCE), see docs/APP_SIGNIN.md | |
| `/api/customer/device-auth/token` | POST | code + verifier | Customer app 15-min `customer_access` token + rotating 30-day refresh token | |
| `/api/customer/device-auth/refresh` | POST | refresh token | Rotates the customer app refresh token | |
| `/api/customer/device-auth/logout` | POST | customer bearer (or refresh token) | Revokes the customer app device | |
| `/api/mobile/auth/verify-otp` | POST | email code (`purpose: 'app_signin'`) | App sign-in: customer or partner app session, see docs/APP_SIGNIN.md | |
| `/api/mobile/auth/google/native` | POST | Google ID token (aud = `GOOGLE_CLIENT_ID`) | App sign-in with native Google | |
| `/api/mobile/auth/google/start` | GET | public (allowlisted `redirect_uri`) | Browser Google sign-in for the apps; sets the `fp_app_signin` flow cookie, runs NextAuth Google via `/auth/app-signin` | |
| `/api/mobile/auth/google/complete` | GET | flow cookie + NextAuth session | Redirects to the app with a 60 s single-use code | |
| `/api/mobile/auth/google/exchange` | POST | one-time code + app + redirect URI | App session from the browser sign-in | |
| `/api/mobile/auth/desktop-session` | POST | customer bearer from a `desktop` device | Sets the NextAuth website session cookie for the desktop app (one shot: signs the device out) | |
| `/api/customer/me` | GET | session or customer bearer | `{ id, email, name, codBlocked }` | |
| `/api/partner/devices` | GET, DELETE | partner | Signed-in apps (with `shopId`); sign one out | |
| `/api/partner/devices/self` | GET, PATCH | partner app token (device) | The calling device; PATCH `{ shopId: string \| null }` picks the shop it prints for (active shop of the same partner) | |
| `/api/partner/shops` | GET, POST | partner (inactive allowed) | The partner's shops `{ _id, name, code, address, location, phone, openHours, isActive, services, effectiveServices, qrUrl }`; GET creates shop 1 for partners without shops. POST validates with zod; services may only switch on what the partner offers (400) | |
| `/api/partner/shops/[id]` | PATCH, DELETE | partner, owner (404 otherwise) | Edit; DELETE deactivates (`isActive: false`), 409 for the last active shop | |
| `/api/partner/shops/[id]/poster` | GET | partner, owner | `?size=a4\|a5` → PDF QR poster (`src/lib/shops/poster.ts`, pdf-lib + qrcode) of `NEXT_PUBLIC_SHOP_LINK_BASE/s/<code>` | |
| `/api/partner/desktop-token` | GET | session | Legacy 30-day token for apps installed before device sign-in | Remove after Phases 5–6 |
| `/api/partner/orders` | GET | partner | Orders assigned to the partner | Phase 3: Partner API v1 (jobs, claim) |
| `/api/partner/orders/[orderId]` | GET, PATCH | partner | GET: one order (desktop summary sheet). PATCH: forward-only status moves (`src/lib/partnerOrderTransitions.ts`), conditional update | Phase 3: order state machine |
| `/api/partner/profile` | GET, POST | partner (inactive allowed) | Apply / edit shop. New partners start `isActive: false`; partners can't set `isActive`, and can't change `razorpayAccountId` after approval | Phase 4 |
| `/api/partner/financials` | GET | partner | | |
| `/api/admin/partners` | GET | admin | | Phase 4 |
| `/api/admin/partners/[id]` | PATCH | admin | Approve/deactivate (`isActive`), set the Route linked account | Phase 4 |

### Admin (all `requireAdmin` except where noted)
`/api/admin/orders`, `orders/[id]`, `orders/[id]/ship`, `pricing`, `info` (GET public: home page reads it), `pdf-viewer` (`requireUser` + owner), `templates/all` (every template with its owner; changes go through `/api/templates/[id]`, which lets admins act on any template), `creator-earnings`, `creator-earnings/process` (RazorpayX payouts), `send-payment-reminder`, `cleanup-pending-orders`, `migrate-*`, `printer-status`, `printer-queue/*`.
The central Printer-API path (`printer-status`, `printer-queue/*`, `/api/printer*`, `/api/printing/*`, `printerClient`, the printer monitor page) was removed in Phase 3: every order is printed by a partner shop.

### Error tracking
| Route | Methods | Guard | Notes |
|---|---|---|---|
| `/api/errors` | POST | public, rate-limited; partner token or WSS signature sets the source | Browser, WSS and partner app reports |
| `/api/admin/errors` | GET | admin | List issues with filters and status counts |
| `/api/admin/errors/[id]` | GET, PATCH | admin | Detail with samples; resolve / ignore / reopen, note |

### Auth and users
`/api/auth/[...nextauth]` (NextAuth), `register`, `verify-email`, `resend-verification`, `forgot-password`, `reset-password`, `setup-password`, `send-otp` (`purpose: 'app_signin'` for app sign-in codes) / `verify-otp` (rate-limited by email and IP), `check-admin` (session only). `/api/user/*` all use the session.

### Templates marketplace
`/api/templates` (list for the browse page: cards only, no Word files or schemas), `create`, `my-templates`, `[id]` (Word file for owner/admin), `[id]/update-file`, `[id]/earnings`, `generate-fill-pdf` (sign-in; PDF in the background with `after()`), `generation-status/[jobId]` (owner only), `download-filled` (sign-in). See `docs/DOCUMENTS.md`.

### Document tools
`extract-placeholders` (sign-in), `parse-docx-structure` (page count preview, rate-limited). Uploads: `upload-file`, `upload-raw-file` (Word/PDF, 20 MB) (both `requireUser`). The order page counts PDF pages in the browser for the preview; the upload recounts. Conversion and file downloads go through `src/lib/documents/` (`docs/DOCUMENTS.md`).

## Library modules (`src/lib`)

| Area | Modules | Notes |
|---|---|---|
| Platform | `env`, `logger`, `mongodb`, `ratelimit`, `jobStore` (Upstash Redis) | |
| Error tracking | `errorTracking/server` (capture, grouping, throttling), `errorTracking/scrub` (privacy, fingerprint), `errorTracking/consoleHook`, `errorTracking/client` | Installed from `src/instrumentation.ts`; browser side via `components/ErrorReporter` |
| Auth | `auth` (NextAuth config), `authz`, `accounts` (find-or-create per sign-in method, shared by the website and the apps), `cronAuth`, `templateAuth`, `otp-store` (email codes: peppered hashes in Redis, 10 min, 5 tries, single use), `authKv` (Upstash KV for short-lived sign-in secrets; in-memory outside production), `appSignIn/*` (app sign-in: Google ID token check, redirect allowlist, sessions, desktop web cookie), `password-reset-store`, `email-verification` | See docs/APP_SIGNIN.md |
| Payments | `payments/quote` (the only price calculation), `payments/money` (paise, fee), `payments/checkout`, `payments/templateCheckout`, `payments/links`, `payments/fulfil` (settle + idempotent side effects), `payments/webhooks`, `payments/reconcile`, `payments/refunds` (refunds, Route transfer release), `payments/signatures`, `payments/razorpayApi`, `payments/client` (browser) | See `docs/PAYMENTS.md` |
| Order page | `src/app/order/page.tsx` (state and payment), `src/components/order/*` (ServiceStep = step 1 service cards with ServiceGrid/ServiceCard shared with `/s/[code]` and chat, ScanShopDialog, FileCard, FileDropzone, ShopPicker, DeliveryChooser, Segmented), `src/lib/order/files.ts` (pure model and price estimate, tested), `src/lib/order/serviceStep.ts` (which cards to show, grouping, what a card presets; tested), `src/lib/order/client.ts` (page counts, uploads with progress), `src/lib/orderStatePersistence.ts` (draft across Google sign-in) | |
| Uploads and delivery | `uploads/pageCount`, `uploads/receipt`, `delivery/rates` (courier quotes), `delivery/options` (what a shop offers, pickup registration, handover code), `delivery/courier` (booking), `partnerOrderView` (hides the handover code from shops) | |
| Pricing settings and payouts | `pricing` (Pricing model access), `razorpayPayouts` (creator payouts via RazorpayX), `orderUtils`, `orderStatePersistence` | |
| Fulfilment | `jobs/service` (create, accept, claim, report, sync), `jobs/deadlines` (customer notice, 24 h refund, cancel), `jobs/assign`, `jobs/scheduler` (QStash), `jobs/emails`, `jobs/deliveryNumber`, `wssClient`, `partnerOrderTransitions`, `shiprocket`, `cartUtils` | |
| Email | `mailer` (one transport), `notificationService`, `invoiceEmail`, `invoiceGenerator`, `dispatch-email`, `adminNotifications` | |
| Documents | `documents/convert` (one converter interface), `documents/fileUrls` (the only way to download stored files), `documents/templates`, `docxProcessor`; providers `cloudmersive`, `freeConverters`, `libreoffice`, `renderPdfService`; `fileTypeDetection` | |
| Storage | `storage` (provider switch), `storage/r2` (Cloudflare R2 + presigned PUT), `storage/cloudinary`, `storage/oracle`, `cloudinary` | Phase 7: merge the two Cloudinary modules |
| Catalogue and shops | `catalog` (products, `catalogForPartner`, `isOptionAllowed`; per shop: `effectiveShopServices`, `catalogForShop`, `shopCatalogPartner`, `shopServicesViolations`), `shops/service` (`getShopsForPartner` with lazy shop 1, `partnerShopView`), `shops/firstShop` (shop 1 from the profile), `shops/migration` (core of `scripts/migrate-partner-shops.ts`), `shops/code` (6-char codes), `shops/links` (`NEXT_PUBLIC_SHOP_LINK_BASE`, `shopUrl`), `shops/public`, `shops/poster`, `shops/appLinks`, `shops/validation`, `order/productPreset` | Prices are the partner's; services are switched off per shop and can never exceed the partner's |
| Chat and chat orders | `chat/service` (conversations, `appendChatMessage`; `ensureOrderConversation` returns the chat an order was placed from), `chat/aiResponder` + `chat/aiLogic` (support assistant, broadcasts only for the customer's own active pickup orders), `chat/limits` (per-user/per-chat limits, atomic bot-reply slot, Gemini cap per chat per day), `chat/cursor` (message paging); `chatOrder/types` (channel-agnostic event/message contract), `chatOrder/engine` (pure `handleEvent` state machine), `chatOrder/parser` (rule-based instruction parser), `chatOrder/gemini` (JSON-schema parse, fallback only), `chatOrder/service` (web adapter: drafts, messages, checkout via `createPrintCheckout`, status hooks) | Prices only from `payments/quote`; options only via `isOptionAllowed` |
| Push notifications | `push/tokens` (Expo token format, save/clear on `CustomerDevice` / `PartnerDevice`), `push/expo` (send in batches of 100, ticket + receipt handling, `checkPushReceipts`), `push/notify` (intents, each sent once via `PushNotification`; partner new-order skips phones with a station heartbeat < 3 min), `push/background` (after()) | See `docs/PUSH_NOTIFICATIONS.md`. Routes: `/api/customer/push-token`, `/api/partner/push-token`, `/api/jobs/push-receipts` (QStash) |
| Maps and geocoding | `maps/helpers` (pure: styles, bounds, markers from partners, map links, address merge; tested), `maps/maplibre` (browser loader), `geo/geocode` (Photon → Nominatim, Redis cache, 1 req/s Nominatim slot; tested), `geo/caller` (rate-limit key), `geo/client` (browser calls), `geo/types` (API contract); components `components/maps/FpMap`, `PinPicker`, `MapBoundary`; routes `api/geo/geocode`, `api/geo/reverse-geocode` | See `docs/MAPS.md` |
| Misc | `seo`, `phoneValidation`, `dates` (`formatDate`, default expected date) | |

## Models (`src/models`)

`Shop` (a partner's physical place with printers: `partnerId`, unique 6-char `code` from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`, 2dsphere `location`, `address`, `phone`, `openHours`, partial `services` (unset = same as the partner), `isActive`; collection `shops`; partners without one get shop 1 from their profile via `scripts/migrate-partner-shops.ts` or lazily), `PartnerDevice` (signed-in partner apps; `shopId` = the shop it prints for), `DeviceAuthCode` (one-time sign-in codes), `CustomerDevice` / `CustomerAuthCode` (customer app devices and sign-in codes; collections `customer_devices`, `customer_auth_codes`), `PrintJob` (one per paid order; collection `print_jobs`; `shopId`), `Payment` (one per payment attempt; amounts in paise, fulfilment steps, events), `WebhookEvent` (processed Razorpay events, 30-day TTL), `ErrorGroup` (error tracking issues, 90-day TTL), `Order` (the only order model; `shopId`; indexes on Razorpay ids, customer email, partner + status, payment status), `PrintJob`, `Partner`, `User`, `Pricing`, `AdminInfo`, `DynamicTemplate`, `CreatorEarning`, `VerificationToken`.
`OrderDraft` (an order built in a chat: items with upload receipts and options, delivery, quote snapshot, payment, `orderId`; newest `seq` per conversation is current; `version` for optimistic updates), `Conversation` (`lastBotReplyAt`, `aiUsage` for the assistant limits), `Shop` (a partner's physical place with printers: `partnerId`, unique 6-char `code` from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`, 2dsphere `location`, `address`, `phone`, `openHours`, partial `services` (unset = same as the partner), `isActive`; collection `shops`; partners without one get shop 1 from their profile via `scripts/migrate-partner-shops.ts` or lazily), `PartnerDevice` (signed-in partner apps; `shopId` = the shop it prints for), `DeviceAuthCode` (one-time sign-in codes), `PrintJob` (one per paid order; collection `print_jobs`; `shopId`), `Payment` (one per payment attempt; amounts in paise, fulfilment steps, events), `WebhookEvent` (processed Razorpay events, 30-day TTL), `ErrorGroup` (error tracking issues, 90-day TTL), `Order` (the only order model; `shopId`; indexes on Razorpay ids, customer email, partner + status, payment status), `PrintJob`, `Partner`, `User`, `Pricing`, `AdminInfo`, `DynamicTemplate`, `CreatorEarning`, `VerificationToken`.

Order state today is spread over `status`, `orderStatus` and `paymentStatus`. Phase 3 replaces this with one status field plus a separate payment status, and adds an `OrderEvent` log.

## Pages (`src/app`)

Customer: `/chat` (chat orders; `?shop=<code>` opens that shop's chat, `?new=1` asks for a shop), `/chat/[conversationId]` (messenger-style order thread), `/`, `/order` (step 1 is a grid of service cards; `?shop=<code>` preselects that shop, `&product=<id>` selects that card and presets new files' options), `/s/[code]` (shop page a QR poster opens: the same service cards with "from" prices, continue into `/order`), `/payment/status/[ref]`, `/orders/[id]/choose`, `/cart`, `/my-orders`, `/orders/[id]`, `/templates/**`, `/my-templates`, `/profile`, `/payout-settings`, `/complete-profile`, `/auth/*`.
Partner: `/partner`, `/partner/dashboard` (Shop tab: `PartnerShopsCard` lists, adds, edits and deactivates shops, opens QR posters), `/partner/desktop-auth` (callback allowlist: `localhost:4321`, `funprintingpartner://`).
Admin: `/admin` (orders and shops), `/admin/orders/[id]`, `/admin/templates`, `/admin/creator-earnings`, `/admin/pricing`, `/admin/info`, `/admin/errors`. `src/app/admin/layout.tsx` wraps them all in `AdminGate` (session + `/api/auth/check-admin`, admin header); the API routes enforce it again server-side. Shared admin pieces: `components/admin/{PageHeader,AdminPartnersView,AdminJobPanel,AdminOrderActions}`; `components/ConfirmDialog` replaces `confirm`/`prompt`.
Static: policies, contact, `sitemap.xml`.

## Checks

| Command | What it runs |
|---|---|
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint flat config (`eslint.config.mjs`) |
| `npm test` | Vitest (`src/**/*.test.ts`, `test/**/*.test.ts`) |
| `npm run build` | `next build`; type and lint errors fail it |

CI (`.github/workflows/ci.yml`) runs all four on every push to `main` and every pull request.
