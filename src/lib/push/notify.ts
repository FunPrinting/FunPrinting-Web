import 'server-only';
import connectDB from '@/lib/mongodb';
import CustomerDevice from '@/models/CustomerDevice';
import PartnerDevice from '@/models/PartnerDevice';
import PushNotification from '@/models/PushNotification';
import Order from '@/models/Order';
import Partner from '@/models/Partner';
import Shop from '@/models/Shop';
import User from '@/models/User';
import type { IConversation } from '@/models/Conversation';
import type { IPrintJob } from '@/models/PrintJob';
import { logger } from '@/lib/logger';
import { runInBackground } from '@/lib/push/background';
import { sendExpoPush, type PushData, type PushMessage } from '@/lib/push/expo';
import type { PushAudience } from '@/lib/push/tokens';

/**
 * Push notification intents for the customer app and the partner phone app.
 *
 * Each intent is sent once: a row in push_notifications with a unique key
 * (e.g. "customer:order_ready:ORD123") is written before sending, so a status reported
 * twice (job heartbeats, webhook + reconcile, a retried request) notifies once. Nothing
 * is recorded or sent when the recipient has no push token.
 *
 * The `push*` functions are the hooks: they run in the background (after the response)
 * and never throw. The `notify*` functions do the work and are awaited by tests.
 *
 * `data` of every notification: { url, kind, orderId?, conversationId? }
 * - customer url: funprinting://orders/<orderId>, chat: funprinting://chat/<conversationId>
 * - partner url (Expo Router path in the partner app): '/' (Jobs), '/orders', '/messages'
 */

/** A device that called the job API this recently is running as a station and gets jobs over the socket. */
export const STATION_FRESH_MS = 3 * 60_000;
const CUSTOMER_CHAT_WINDOW_MS = 60_000;
const PARTNER_CHAT_WINDOW_MS = 2 * 60_000;

export const customerOrderUrl = (orderId: string) => `funprinting://orders/${encodeURIComponent(orderId)}`;
export const customerChatUrl = (conversationId: string) => `funprinting://chat/${encodeURIComponent(conversationId)}`;
export const PARTNER_URLS = { jobs: '/', orders: '/orders', messages: '/messages' } as const;

export type SendOutcome = 'sent' | 'duplicate' | 'no_tokens' | 'skipped';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const sentence = (s?: string) => (s ? s.trim().replace(/[.!\s]+$/, '') : '');

// ---------------------------------------------------------------------------
// Sending once
// ---------------------------------------------------------------------------

async function sendOnce(
  key: string,
  audience: PushAudience,
  tokens: string[],
  message: Omit<PushMessage, 'to'>
): Promise<SendOutcome> {
  if (!tokens.length) return 'no_tokens';
  try {
    await PushNotification.create({ key, audience, kind: message.data.kind, orderId: message.data.orderId, conversationId: message.data.conversationId });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return 'duplicate';
    throw error;
  }
  const result = await sendExpoPush(audience, tokens.map((to) => ({ ...message, to, title: clip(message.title, 80), body: clip(message.body, 180) })));
  if (!result.sent && !result.invalidTokens.length) {
    // Expo unreachable or refused the request: let a later report of the same change try again
    await PushNotification.deleteOne({ key });
    return 'skipped';
  }
  await PushNotification.updateOne({ key }, { $set: { sent: result.sent } });
  logger.info({ key, sent: result.sent, failed: result.failed }, 'push notification sent');
  return 'sent';
}

const unique = (rows: Array<{ expoPushToken?: string }>) => [...new Set(rows.map((r) => r.expoPushToken).filter((t): t is string => Boolean(t)))];

/** Signed-in customer app installations of the account. */
async function customerTokens(owner: { userId?: string | null; email?: string | null }): Promise<string[]> {
  let userId = owner.userId && /^[0-9a-fA-F]{24}$/.test(String(owner.userId)) ? String(owner.userId) : '';
  if (!userId && owner.email) {
    const user = await User.findOne({ email: String(owner.email).trim().toLowerCase() }).select('_id').lean<{ _id: unknown } | null>();
    userId = user ? String(user._id) : '';
  }
  if (!userId) return [];
  const rows = await CustomerDevice.find({ userId, revokedAt: { $exists: false }, refreshExpiresAt: { $gt: new Date() }, expoPushToken: { $exists: true } })
    .select('expoPushToken')
    .lean<Array<{ expoPushToken?: string }>>();
  return unique(rows);
}

/** Signed-in partner phones with a token, filtered further by `extra`. */
async function partnerTokens(partnerId: string, extra: Record<string, unknown> = {}): Promise<string[]> {
  const rows = await PartnerDevice.find({ partnerId, revokedAt: { $exists: false }, refreshExpiresAt: { $gt: new Date() }, expoPushToken: { $exists: true }, ...extra })
    .select('expoPushToken')
    .lean<Array<{ expoPushToken?: string }>>();
  return unique(rows);
}

// ---------------------------------------------------------------------------
// Order details for the text
// ---------------------------------------------------------------------------

interface OrderInfo {
  orderId: string;
  userId?: string;
  email?: string;
  partnerId?: string;
  shopId?: string;
  shopName: string;
  /** Where to collect it: pickup point, else the shop */
  place: string;
  slot?: string;
}

async function shopNameFor(shopId?: string, partnerId?: string): Promise<string> {
  if (shopId && /^[0-9a-fA-F]{24}$/.test(shopId)) {
    const shop = await Shop.findById(shopId).select('name').lean<{ name?: string } | null>();
    if (shop?.name) return shop.name;
  }
  if (partnerId && /^[0-9a-fA-F]{24}$/.test(partnerId)) {
    const partner = await Partner.findById(partnerId).select('businessName').lean<{ businessName?: string } | null>();
    if (partner?.businessName) return partner.businessName;
  }
  return 'your print shop';
}

async function loadOrder(orderId: string): Promise<OrderInfo | null> {
  await connectDB();
  const o = await Order.findOne({ orderId })
    .select('orderId userId customerInfo.email partnerId shopId deliveryOption.partnerId deliveryOption.shopId deliveryOption.pickupLocation.name deliveryOption.partnerDeliveryPoint deliveryOption.scheduledSlot.label')
    .lean<Record<string, any> | null>();
  if (!o) return null;
  const partnerId = String(o.deliveryOption?.partnerId || o.partnerId || '') || undefined;
  const shopId = String(o.shopId || o.deliveryOption?.shopId || '') || undefined;
  const shopName = await shopNameFor(shopId, partnerId);
  return {
    orderId: o.orderId,
    userId: o.userId ? String(o.userId) : undefined,
    email: o.customerInfo?.email,
    partnerId,
    shopId,
    shopName,
    place: o.deliveryOption?.pickupLocation?.name || o.deliveryOption?.partnerDeliveryPoint || shopName,
    slot: o.deliveryOption?.scheduledSlot?.label || undefined,
  };
}

// ---------------------------------------------------------------------------
// Customer: order status
// ---------------------------------------------------------------------------

type StatusText = { kind: string; title: string; body: (o: OrderInfo, opts: StatusOpts) => string };
export interface StatusOpts {
  /** Why it was cancelled (a sentence for the customer). */
  reason?: string;
  /** A refund was started with the cancellation. */
  refund?: boolean;
}

const COMPLETED_KIND = 'order_completed';
const CANCELLED_KIND = 'order_cancelled';

/** Order status → notification. Statuses not listed (processing, printed…) send nothing. */
const CUSTOMER_STATUS: Record<string, StatusText> = {
  paid: { kind: 'order_paid', title: 'Payment received', body: (o) => `Order ${o.orderId} at ${o.shopName} is paid. We'll let you know when it's printing.` },
  printing: { kind: 'order_printing', title: 'Printing started', body: (o) => `${o.shopName} is printing order ${o.orderId}.` },
  ready_for_pickup: {
    kind: 'order_ready',
    title: 'Ready for pickup',
    body: (o) => `Order ${o.orderId} is ready for pickup at ${o.place}${o.slot ? `, ${o.slot}` : ''}.`,
  },
  dispatched: { kind: 'order_dispatched', title: 'Out for delivery', body: (o) => `Order ${o.orderId} from ${o.shopName} is on the way.` },
  delivered: { kind: COMPLETED_KIND, title: 'Delivered', body: (o) => `Order ${o.orderId} from ${o.shopName} was delivered.` },
  completed: { kind: COMPLETED_KIND, title: 'Order complete', body: (o) => `Order ${o.orderId} from ${o.shopName} is complete. Thank you!` },
  cancelled: {
    kind: CANCELLED_KIND,
    title: 'Order cancelled',
    body: (o, opts) =>
      `Order ${o.orderId} at ${o.shopName} was cancelled.${opts.reason ? ` ${sentence(opts.reason)}.` : ''}${opts.refund ? ' Your refund is on its way.' : ''}`,
  },
  refunded: { kind: CANCELLED_KIND, title: 'Refund issued', body: (o) => `Order ${o.orderId} at ${o.shopName} was refunded.` },
};

export async function notifyCustomerOrderStatus(orderId: string, status: string, opts: StatusOpts = {}): Promise<SendOutcome> {
  const text = CUSTOMER_STATUS[status];
  if (!text) return 'skipped';
  const order = await loadOrder(orderId);
  if (!order) return 'skipped';
  const tokens = await customerTokens(order);
  const data: PushData = { url: customerOrderUrl(orderId), kind: text.kind, orderId };
  return sendOnce(`customer:${text.kind}:${orderId}`, 'customer', tokens, { title: text.title, body: text.body(order, opts), data, channelId: 'orders' });
}

/** Hook: an order's status changed. */
export function pushOrderStatus(orderId: string, status: string, opts: StatusOpts = {}): void {
  if (!CUSTOMER_STATUS[status]) return;
  runInBackground('order status push', () => notifyCustomerOrderStatus(orderId, status, opts));
}

// ---------------------------------------------------------------------------
// Customer: COD decision
// ---------------------------------------------------------------------------

export async function notifyCustomerCod(orderId: string, decision: 'approved' | 'declined', reason?: string): Promise<SendOutcome> {
  const order = await loadOrder(orderId);
  if (!order) return 'skipped';
  const tokens = await customerTokens(order);
  const kind = decision === 'approved' ? 'cod_approved' : 'cod_declined';
  const body =
    decision === 'approved'
      ? `${order.shopName} approved order ${orderId}. It's in the print queue; pay in cash when you collect it.`
      : `${order.shopName} declined Cash on Pickup for order ${orderId}${reason ? `: ${sentence(reason)}` : ''}. You can still order and pay online.`;
  return sendOnce(`customer:${kind}:${orderId}`, 'customer', tokens, {
    title: decision === 'approved' ? 'Cash on Pickup approved' : 'Cash on Pickup declined',
    body,
    data: { url: customerOrderUrl(orderId), kind, orderId },
    channelId: 'orders',
  });
}

export function pushCodDecision(orderId: string, decision: 'approved' | 'declined', reason?: string): void {
  runInBackground('cod decision push', () => notifyCustomerCod(orderId, decision, reason));
}

// ---------------------------------------------------------------------------
// Chat messages (both directions)
// ---------------------------------------------------------------------------

type ChatConv = Pick<IConversation, 'conversationId' | 'orderId' | 'partnerId' | 'partnerName' | 'customerEmail' | 'customerName'>;
export interface ChatMessageInfo {
  id: string;
  senderType: string;
  senderName: string;
  body: string;
  metadata?: Record<string, unknown>;
}

/**
 * A new chat message: shop/assistant → customer, customer → shop phones (pushPrefs.chat).
 * Order-assistant traffic is skipped (status updates have their own notifications; button
 * taps are the customer using the chat). At most one push per conversation per window.
 */
export async function notifyChatMessage(conv: ChatConv, msg: ChatMessageInfo, now = Date.now()): Promise<SendOutcome> {
  const kind = typeof msg.metadata?.kind === 'string' ? msg.metadata.kind : '';
  const data: PushData = { url: '', kind: 'chat_message', conversationId: conv.conversationId, ...(conv.orderId ? { orderId: conv.orderId } : {}) };
  if (msg.senderType === 'customer') {
    if (kind.startsWith('order_')) return 'skipped';
    await connectDB();
    const tokens = await partnerTokens(String(conv.partnerId), { 'pushPrefs.chat': { $ne: false } });
    const window = Math.floor(now / PARTNER_CHAT_WINDOW_MS);
    return sendOnce(`partner:chat:${conv.conversationId}:${window}`, 'partner', tokens, {
      title: msg.senderName || conv.customerName || 'Customer',
      body: conv.orderId ? `Order ${conv.orderId}: ${msg.body}` : msg.body,
      data: { ...data, url: PARTNER_URLS.messages },
      channelId: 'chat',
    });
  }
  if (msg.senderType !== 'partner' && msg.senderType !== 'ai_bot') return 'skipped';
  if (kind === 'order_bot') return 'skipped';
  await connectDB();
  let owner: { userId?: string; email?: string } = { email: conv.customerEmail };
  if (conv.orderId) {
    const o = await Order.findOne({ orderId: conv.orderId }).select('userId customerInfo.email').lean<{ userId?: string; customerInfo?: { email?: string } } | null>();
    if (o) owner = { userId: o.userId, email: o.customerInfo?.email || conv.customerEmail };
  }
  const tokens = await customerTokens(owner);
  const window = Math.floor(now / CUSTOMER_CHAT_WINDOW_MS);
  return sendOnce(`customer:chat:${conv.conversationId}:${window}`, 'customer', tokens, {
    title: msg.senderName || conv.partnerName || 'Your print shop',
    body: msg.body,
    data: { ...data, url: customerChatUrl(conv.conversationId) },
    channelId: 'chat',
  });
}

export function pushChatMessage(conv: ChatConv, msg: ChatMessageInfo): void {
  if (!['customer', 'partner', 'ai_bot'].includes(msg.senderType)) return;
  runInBackground('chat push', () => notifyChatMessage(conv, msg));
}

// ---------------------------------------------------------------------------
// Partner: new orders and failing jobs
// ---------------------------------------------------------------------------

/** Phones that want new-order pushes and are not running as a station right now (see STATION_FRESH_MS). */
function newOrderDeviceFilter(shopId?: string, now = Date.now()): Record<string, unknown> {
  return {
    'pushPrefs.newOrders': { $ne: false },
    $and: [
      { $or: [{ stationSeenAt: { $exists: false } }, { stationSeenAt: { $lt: new Date(now - STATION_FRESH_MS) } }] },
      // A phone set to one shop only hears about that shop's orders (and orders without a shop)
      ...(shopId ? [{ shopId: { $in: [null, '', shopId] } }] : []),
    ],
  };
}

type NewJob = Pick<IPrintJob, 'jobId' | 'orderId' | 'partnerId' | 'shopId' | 'status' | 'deliveryOption' | 'paymentMethod'>;

export async function notifyPartnerNewOrder(job: NewJob): Promise<SendOutcome> {
  if (!job.partnerId || !['pending_acceptance', 'queued'].includes(job.status)) return 'skipped';
  // A COD job exists because the shop just approved it (cod_request announced the order)
  if (job.paymentMethod === 'cod') return 'skipped';
  await connectDB();
  const tokens = await partnerTokens(job.partnerId, newOrderDeviceFilter(job.shopId));
  if (!tokens.length) return 'no_tokens';
  const shopName = await shopNameFor(job.shopId, job.partnerId);
  const slot = job.deliveryOption?.scheduledSlot?.label;
  const toAccept = job.status === 'pending_acceptance';
  return sendOnce(`partner:new_order:${job.orderId}`, 'partner', tokens, {
    title: toAccept ? 'New order to accept' : 'New order to print',
    body: `Order ${job.orderId} at ${shopName}${toAccept ? ' is waiting for you to accept it' : ' is ready to print'}.${slot ? ` Slot: ${slot}.` : ''}`,
    data: { url: PARTNER_URLS.jobs, kind: 'new_order', orderId: job.orderId },
    channelId: 'orders',
    priority: 'high',
  });
}

export function pushNewOrder(job: NewJob): void {
  runInBackground('new order push', () => notifyPartnerNewOrder(job));
}

/** A Cash on Pickup order waiting for the shop's approval (no print job yet). */
export async function notifyPartnerCodRequest(orderId: string): Promise<SendOutcome> {
  const order = await loadOrder(orderId);
  if (!order?.partnerId) return 'skipped';
  const tokens = await partnerTokens(order.partnerId, newOrderDeviceFilter(order.shopId));
  return sendOnce(`partner:cod_request:${orderId}`, 'partner', tokens, {
    title: 'New Cash on Pickup order',
    body: `Order ${orderId} at ${order.shopName} needs your approval before printing.`,
    data: { url: PARTNER_URLS.orders, kind: 'cod_request', orderId },
    channelId: 'orders',
    priority: 'high',
  });
}

export function pushCodRequest(orderId: string): void {
  runInBackground('cod request push', () => notifyPartnerCodRequest(orderId));
}

type FailedJob = Pick<IPrintJob, 'jobId' | 'orderId' | 'partnerId' | 'shopId' | 'version' | 'failureCount'>;

/** A job failed MAX_PRINT_FAILURES times in a row. Sent to every phone of the partner. */
export async function notifyPartnerJobAttention(job: FailedJob): Promise<SendOutcome> {
  if (!job.partnerId) return 'skipped';
  await connectDB();
  const tokens = await partnerTokens(job.partnerId);
  if (!tokens.length) return 'no_tokens';
  const shopName = await shopNameFor(job.shopId, job.partnerId);
  return sendOnce(`partner:job_attention:${job.jobId}:${job.version}`, 'partner', tokens, {
    title: 'Print job needs attention',
    body: `Order ${job.orderId} at ${shopName} failed to print ${job.failureCount ?? 3} times. Check the printer, then retry or cancel it.`,
    data: { url: PARTNER_URLS.jobs, kind: 'job_attention', orderId: job.orderId },
    channelId: 'orders',
    priority: 'high',
  });
}

export function pushJobAttention(job: FailedJob): void {
  runInBackground('job attention push', () => notifyPartnerJobAttention(job));
}

// ---------------------------------------------------------------------------
// Station heartbeat
// ---------------------------------------------------------------------------

/** Records that a device is using the job API (throttled to one write per 30 s). */
export async function markStationSeen(deviceId: string, now = new Date()): Promise<void> {
  await connectDB();
  await PartnerDevice.updateOne(
    { deviceId, revokedAt: { $exists: false }, $or: [{ stationSeenAt: { $exists: false } }, { stationSeenAt: { $lt: new Date(now.getTime() - 30_000) } }] },
    { $set: { stationSeenAt: now } }
  );
}
