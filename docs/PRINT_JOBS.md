# Print jobs

Every paid print order becomes one **print job** (`PrintJob`, collection `print_jobs`) owned by the shop the customer chose. The platform's own shop is an ordinary partner. **Jobs are never moved to another shop.**

Code: `src/lib/jobs/`. Partner API: `/api/partner/v1/jobs`.

## Lifecycle

```
paid ─► pending_acceptance ─accept─► queued ─claim─► claimed ─► printing ─► printed
        (manual shops)               (auto shops start here)
             │                          │
             └──── decline / customer refund / 24 h / admin cancel ────► cancelled
```

| Status | Meaning |
|---|---|
| `pending_acceptance` | Manual-mode shop must accept it |
| `queued` | In the shop's queue, waiting for a device |
| `claimed` | A device has taken it (5-minute lease) |
| `printing` | The device reported that printing started |
| `printed` | Done; order becomes `printed`, the shop's held payout is released |
| `failed` | Printing failed; back in the queue (flagged after 3 failures) |
| `cancelled` | Declined, refunded, or cancelled by an admin |

The order's status follows the job forward (`paid` → `processing` → `printing` → `printed`). If a shop updates the order from its order list instead (web dashboard, mobile app, current desktop app), the job follows the order.

## Shop settings

Partners choose on their dashboard (`/api/partner/profile` `acceptanceMode`):
- **Automatic** (default): paid orders go straight to the print queue.
- **Manual**: each order must be accepted first.

## When the shop doesn't take the order

| When | What happens |
|---|---|
| 10 minutes after payment, not accepted or claimed | The customer is emailed (once) and sees a banner in My Orders: **Keep waiting** or **Refund now** (`/orders/<id>/choose`). The order stays with the shop, which can still accept. |
| The shop declines | Refunded straight away |
| 24 hours after payment, still not accepted or claimed | Refunded automatically |
| Shop deactivated after checkout | Refunded straight away |

Once a shop accepts or a device claims the job, no deadline applies. After printing has started, only an admin can cancel (with `force`).

Deadlines run in three ways, so a missed one is always picked up:
1. **QStash** delayed messages to `/api/jobs/deadline` at the exact time (needs `QSTASH_TOKEN`, signing keys and `APP_BASE_URL`);
2. a sweep each time a partner device lists its jobs;
3. the daily reconcile cron.

## Partner API (devices)

Auth: the partner device token (`Authorization: Bearer`), plus `x-device-id` (a stable id the app generates once, 8–64 characters `[A-Za-z0-9_.:-]`).

| Call | Purpose |
|---|---|
| `GET /api/partner/v1/jobs?scope=active\|history` | The shop's jobs, with files and options |
| `POST /api/partner/v1/jobs/claim` | Take the oldest queued job (or `{ job: null }`) |
| `POST /api/partner/v1/jobs/<jobId>` `{ action: 'accept' }` | Manual shops accept |
| `… { action: 'reject', reason? }` | Decline (customer is refunded) |
| `… { action: 'claim' }` | Take a specific job |
| `… { action: 'report', status: 'printing' }` | Started / still printing (renews the 5-minute lease) |
| `… { action: 'report', status: 'printed' }` | Done |
| `… { action: 'report', status: 'failed', error }` | Failed; back in the queue |
| `… { action: 'report', status: 'release' }` | Give it back without printing |
| `… { action: 'retry' }` | Failed, queued, or stuck (device lease ran out) job back to the queue; clears the claim, `needsAttention`, `lastError`, `failureCount` |
| `… { action: 'reprint', reason? }` | Printed job printed again (unlimited, logged, `reprintCount` + 1). No second payout release, no invoice. 409 if the order is cancelled/refunded |
| `… { action: 'cancel', reason }` | Cancel before printing (reason 3–200 chars, shown to the customer). Online payments refunded; COD/unpaid just cancelled. 409 once printed |
| `… { action: 'dismiss_attention' }` | Clear the `needsAttention` flag |

`retry`, `reprint`, `cancel` and `dismiss_attention` need no device id, so the web dashboard (NextAuth session, no `Authorization` header) uses the same route. Another shop's job is always 404. History records them as `retried`, `reprinted`, `cancelled_by_shop`, `attention_dismissed` with actor `partner:<partnerId>` (plus `via device:<id>` in the detail when sent from an app). Job objects include `needsAttention`, `lastError`, `failureCount` (failures since the last retry/reprint) and `reprintCount`.

Devices fetch the job list on start-up, on every socket reconnect, and when the socket server sends `jobs:available`. The socket carries no job data, so a device that was offline misses nothing. Two devices can't print the same job: a claim is atomic, and a device that stops reporting loses its lease after 5 minutes.

The desktop app (partner-desktop, from Phase 5) works this way: it takes **one job at a time** (claim, print every file, report `printed` or `failed`), sends `printing` every 2 minutes as a heartbeat, and also re-fetches every minute. Several computers can share a shop's queue. Manual-mode shops accept or decline in the app as well as on the dashboard.

The mobile app (partner-mobile, from Phase 6) is a companion by default: it lists jobs and lets manual-mode shops accept or decline. In **print station** mode it works like the desktop app, but claims a specific job by id (`{ action: 'claim' }`) and only one it can print (PDF/images, and options its printer supports), leaving the rest for a computer.

Apps on a token without a device id can't connect to the relay or claim jobs. Every app signs in as a device and pulls jobs from `/api/partner/v1/jobs`; the relay only sends `jobs:available`.

## Orders from before print jobs

Orders paid before this system have no job and are left alone. If an admin uses **Send to shop**, a job is created **without deadlines or automatic refunds**; if the order is already processing or printed, the job just records that (re-printing needs **Print again**, i.e. `force`).

## Safety rules

- A refund is never issued once the shop has accepted, a device has claimed, or the order has moved to processing or later. The check is part of the cancel update, so a shop accepting at the same moment wins.
- System refunds are saved on the payment before Razorpay is called and retried by the reconcile job if Razorpay fails.
- A payment refunded by any route cancels its job (unless already printed).
- A job that a device is printing is never handed to another device, even after its lease runs out; it is flagged instead.

## Admin

Admins handle money and policy; shops manage their own orders. The admin order page shows the job read-only, with cancel and refund, and an **Emergency override** section.

`POST /api/admin/orders/<id>/job`:
- `{ action: 'resend', force?, overrideReason }`: emergency override; 400 without a non-empty `overrideReason`, which is saved in the history (`resent` / `resent_forced`, detail `override: …`). `force` re-queues a job that was taken or printed (prints again).
- `{ action: 'cancel', reason, refund = true, force = false }`.

`PATCH /api/admin/orders/<id>` `{ status, overrideReason }`: emergency status change; 400 without `overrideReason`, logged in the job history as `admin_override`.

`GET /api/admin/orders/<id>/job` returns the job with its full history.

## Environment

| Variable | Purpose |
|---|---|
| `QSTASH_TOKEN` | Publish deadline messages (optional; sweeps cover it) |
| `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY` | Verify `/api/jobs/deadline` calls |
| `APP_BASE_URL` | Public URL QStash calls back to |
| `WSS_API_URL`, `WSS_DISPATCH_SECRET` | `jobs:available` notifications |
