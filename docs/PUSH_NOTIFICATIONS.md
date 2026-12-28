# Push notifications

Expo push notifications for the **customer app** (`com.funprinting.customer`) and the
**partner phone app** (`com.funprinting.partner`). Print stations (desktop, and the phone
in station mode) still get jobs through `funprinting-wss`; push is for apps that are closed
or in the background.

Code: `src/lib/push/` (`tokens.ts`, `expo.ts`, `notify.ts`, `background.ts`).

## Registering a token

| Endpoint | Auth | Body | Response |
|---|---|---|---|
| `POST /api/customer/push-token` | `Authorization: Bearer <customer access token>` (customer app only; a web session gets 403) | `{ token, platform }` | `{ success: true }` |
| `DELETE /api/customer/push-token` | same | none | `{ success: true }` |
| `POST /api/partner/push-token` | `Authorization: Bearer <partner access token>` from device sign-in (legacy tokens without a device: 403) | `{ token, platform, pushPrefs?: { newOrders?: boolean, chat?: boolean } }` | `{ success: true, pushPrefs: { newOrders, chat } }` |
| `DELETE /api/partner/push-token` | same | none | `{ success: true }` (pushPrefs are kept) |

- `token`: `ExponentPushToken[...]` or `ExpoPushToken[...]` (at most 255 characters); `platform`: `ios` or `android`. Anything else: 400.
- The token is stored on the device in the access token (`did`): `CustomerDevice.expoPushToken` / `PartnerDevice.expoPushToken`. Registering a token removes it from any other device row that had it (an earlier sign-in on the same phone).
- `pushPrefs` default to `true`; fields that are sent replace the stored ones.
- A signed-out device (customer logout, partner device revoke, refresh-token reuse) loses its token. A signed-out device gets 401.
- Call POST after sign-in and whenever Expo gives the app a new token; call DELETE when the user turns notifications off.

## Notifications

`data` of every notification: `{ url: string, kind: string, orderId?: string, conversationId?: string }`.
The app opens `url` when the notification is tapped. Android channels: `orders` and `chat`.

### Customer app

| kind | When (hook) | url | Example text |
|---|---|---|---|
| `order_paid` | online payment settled (`payments/fulfil` markOrderPaid) | `funprinting://orders/<id>` | "Order ORD123 at North Gate Prints is paid. We'll let you know when it's printing." |
| `order_printing` | job reported printing / shop set printing (`jobs/service` syncOrderFromJob, `PATCH /api/partner/orders/[id]`) | same | "North Gate Prints is printing order ORD123." |
| `order_ready` | `ready_for_pickup` (partner order update) | same | "Order ORD123 is ready for pickup at North Gate, 4–5 pm." |
| `order_dispatched` | `dispatched` (shop delivery or courier booking) | same | "Order ORD123 from North Gate Prints is on the way." |
| `order_completed` | `delivered` (shop, courier webhook) or `completed` (shop, COD cash collected) | same | "Order ORD123 from North Gate Prints is complete. Thank you!" |
| `order_cancelled` | `jobs/deadlines` cancelJob (shop declined, 24 h refund, shop cancel, customer refund choice), refund webhook, COD no-show | same | "Order ORD123 at North Gate Prints was cancelled. The print shop could not take your order. Your refund is on its way." |
| `cod_approved` / `cod_declined` | `POST /api/partner/orders/[id]/cod` | same | "North Gate Prints approved order ORD123. …" |
| `chat_message` | shop or assistant message (`chat/service` appendChatMessage) | `funprinting://chat/<conversationId>` | title = sender, body = message |

Not sent: order-assistant status posts in a chat (`metadata.kind: 'order_bot'`; the order
notifications cover them), system messages, admin status overrides, and QR self-collection
(the customer is the one doing it).

### Partner app

| kind | When | url | Who |
|---|---|---|---|
| `new_order` | a print job is created (`createJobForOrder`), priority high; not for COD jobs (the shop just approved those) | `/` (Jobs tab) | phones with `pushPrefs.newOrders` on, **no station heartbeat in the last 3 minutes**, and set to this shop (or no shop) |
| `cod_request` | a Cash on Pickup order waits for approval (checkout) | `/orders` | same as `new_order` |
| `chat_message` | customer message (not order-assistant button taps) | `/messages` | phones with `pushPrefs.chat` on |
| `job_attention` | the job failed 3 times in a row (again after a retry) | `/` | every phone of the partner |

Station heartbeat: every call to the partner job API (`/api/partner/v1/jobs*`) with a
device token sets `PartnerDevice.stationSeenAt` (at most every 30 s). The apps poll that
API every minute while running, so a running app gets jobs over the socket instead.

## Sending once

Each intent has a unique key in `push_notifications` (e.g. `customer:order_ready:ORD123`,
`partner:new_order:ORD123`, `partner:job_attention:<jobId>:<version>`), written before
sending, so a status reported several times notifies once. Chat pushes are limited to one
per conversation per minute (customer) or two minutes (partner). Nothing is recorded when
the recipient has no token. If Expo can't be reached at all, the key is released so a
later report of the same change can try again. Rows expire after 90 days.

Sending never delays a response: hooks schedule the work with Next's `after()`.

## Expo API

- `POST https://exp.host/--/api/v2/push/send`, at most 100 messages per request, one app
  per request (Expo refuses requests that mix projects). `Authorization: Bearer
  $EXPO_ACCESS_TOKEN` when set (only needed with enhanced push security). One retry on
  network errors, 429 and 5xx.
- Ticket `DeviceNotRegistered` → the token is cleared at once.
- Accepted tickets are stored in `push_tickets`. A QStash message (one per 15-minute
  window) calls `POST /api/jobs/push-receipts` about 15 minutes later; the reconcile cron
  (`/api/cron/reconcile-payments`) checks too. Receipt `DeviceNotRegistered` → token
  cleared. Tickets without a receipt are kept up to 24 hours (TTL 2 days).
