import 'server-only';
import connectDB from '@/lib/mongodb';
import { logger } from '@/lib/logger';
import ChatMessage, { type IChatMessage } from '@/models/ChatMessage';
import Conversation, { type IConversation } from '@/models/Conversation';
import OrderDraft, { type IOrderDraft } from '@/models/OrderDraft';
import Partner from '@/models/Partner';
import Payment, { type IPayment } from '@/models/Payment';
import User from '@/models/User';
import { appendChatMessage } from '@/lib/chat/service';
import { mayCallGemini } from '@/lib/chat/aiResponder';
import { shopCatalogPartner, type CatalogPartner } from '@/lib/catalog';
import { checkoutPartnerPricing } from '@/lib/payments/quote';
import { CheckoutError, createPrintCheckout, printCheckoutSchema, resolveCheckoutShop, type PrintCheckoutInput } from '@/lib/payments/checkout';
import { courierReady, getDeliveryOptions, type PartnerDeliveryFields } from '@/lib/delivery/options';
import { buildScheduleCalendar, type ScheduleSlotTemplate } from '@/lib/scheduling';
import { getBookedSlotCounts } from '@/lib/schedulingServer';
import { parcelWeightKg } from '@/lib/payments/quote';
import type { PartnerCodConfig } from '@/lib/cod';
import type { PartnerForFirstShop } from '@/lib/shops/firstShop';
import type { SessionUser } from '@/lib/authz';
import type { IShop } from '@/models/Shop';
import { buildItemCard, capabilities, deliveryLabel, handleEvent, itemSummary, newDraft, toQuoteFile, type EngineContext, type EngineShop, type SlotChoice } from '@/lib/chatOrder/engine';
import { parseInstruction, parsePageList } from '@/lib/chatOrder/parser';
import { looksLikeInstruction, parseWithGemini } from '@/lib/chatOrder/gemini';
import type { BotMessage, ChatOrderEvent, DeliveryAddress, DeliveryChoice, ItemCard, OrderDraftData } from '@/lib/chatOrder/types';

/**
 * The website adapter around the pure engine (engine.ts): loads the shop context,
 * stores drafts (optimistic concurrency on `version`) and chat messages, and runs the
 * engine's effects. Checkout is the same createPrintCheckout as /api/checkout.
 *
 * Messages: customer actions are stored as customer messages (what they tapped or
 * sent), engine replies as ai_bot messages with metadata { kind: 'order_bot', draftId,
 * cards, buttons }. A WhatsApp adapter would send the same BotMessages out instead.
 */

type LeanDraft = IOrderDraft & { _id: unknown };

export function toData(doc: LeanDraft): OrderDraftData {
  return {
    id: String(doc._id),
    conversationId: doc.conversationId,
    userId: doc.userId,
    userEmail: doc.userEmail,
    partnerId: doc.partnerId,
    shopId: doc.shopId,
    state: doc.state,
    items: doc.items ?? [],
    selectedItemId: doc.selectedItemId,
    delivery: doc.delivery ?? { type: 'pickup' },
    quote: doc.quote,
    payment: doc.payment,
    orderId: doc.orderId,
    customer: doc.customer ?? { name: 'Customer' },
    awaiting: doc.awaiting ?? null,
    quoteSeq: doc.quoteSeq ?? 0,
    statusPosted: doc.statusPosted ?? [],
    version: doc.version ?? 0,
  };
}

// --- context -----------------------------------------------------------------------

type PartnerDoc = PartnerDeliveryFields &
  CatalogPartner & {
    _id: unknown;
    businessName?: string;
    isActive?: boolean;
    deliveryPoints?: Array<{ name: string; isActive?: boolean }>;
    scheduleSlots?: ScheduleSlotTemplate[];
    cod?: Partial<PartnerCodConfig>;
  };

const SLOTS_SHOWN = 6;

function slotChoices(partner: PartnerDoc, target: 'store' | 'pickup_point', pickupPointName: string | undefined, booked: Record<string, number>, now: Date): SlotChoice[] {
  const days = buildScheduleCalendar({ partnerSlots: partner.scheduleSlots, target, pickupPointName, bookedCounts: booked, now, daysCount: 3 });
  const out: SlotChoice[] = [];
  for (const d of days) {
    for (const s of d.slots) {
      if (s.isFull) continue;
      out.push({ date: d.date, slotId: s.id, label: s.label, dayLabel: d.isToday ? 'Today' : d.isTomorrow ? 'Tomorrow' : `${d.weekdayShort} ${d.dayNumber}` });
      if (out.length >= SLOTS_SHOWN) return out;
    }
  }
  return out;
}

export async function loadPartnerShop(partnerId: string | undefined, shopId: string | undefined, now = new Date(), { withSlots = true }: { withSlots?: boolean } = {}): Promise<{ shop: EngineShop; partner: PartnerDoc; shopDoc: IShop | null } | null> {
  if (!partnerId || !/^[0-9a-fA-F]{24}$/.test(partnerId)) return null;
  const partner = await Partner.findOne({ _id: partnerId, isActive: true })
    .select('businessName servicesOffered pricing supportedPrinters deliveryPoints scheduleSlots cod delivery location address phoneNumbers userId isActive')
    .lean<PartnerDoc | null>();
  if (!partner) return null;
  let shopDoc: IShop | null = null;
  try {
    shopDoc = await resolveCheckoutShop(partner as unknown as PartnerForFirstShop, shopId);
  } catch (error) {
    if (error instanceof CheckoutError) return null; // the chosen shop was deactivated
    throw error;
  }
  const points = (partner.deliveryPoints ?? []).filter((p) => p.isActive !== false).map((p) => p.name);
  const slots: Record<string, SlotChoice[]> = { '': [] };
  if (withSlots) {
    const [storeBooked, pointBooked] = await Promise.all([
      getBookedSlotCounts(String(partner._id), { target: 'store', days: 4, now }),
      points.length ? getBookedSlotCounts(String(partner._id), { target: 'pickup_point', days: 4, now }) : Promise.resolve({}),
    ]);
    slots[''] = slotChoices(partner, 'store', undefined, storeBooked, now);
    for (const p of points) slots[p] = slotChoices(partner, 'pickup_point', p, pointBooked, now);
  }
  return {
    partner,
    shopDoc,
    shop: {
      partnerId: String(partner._id),
      shopId: shopDoc ? String(shopDoc._id) : undefined,
      name: shopDoc?.name || partner.businessName || 'Print shop',
      catalog: shopCatalogPartner(partner, shopDoc),
      pricing: checkoutPartnerPricing(partner.pricing),
      pickupPoints: points,
      slots,
      cod: partner.cod,
      offersDelivery: courierReady(partner) || Boolean(partner.delivery?.self?.enabled),
    },
  };
}

/** Events from the server (payments, job status) never need pickup slots. */
const SERVER_EVENTS = new Set<ChatOrderEvent['type']>(['checkout_created', 'checkout_failed', 'payment_completed', 'payment_expired', 'order_status']);

async function loadContext(draft: OrderDraftData, event: ChatOrderEvent, now = new Date()): Promise<EngineContext> {
  const [loaded, user] = await Promise.all([
    loadPartnerShop(draft.partnerId, draft.shopId, now, { withSlots: !SERVER_EVENTS.has(event.type) }),
    User.findOne({ email: draft.userEmail }).select('failedCodCount codBlocked').lean<{ failedCodCount?: number; codBlocked?: boolean } | null>(),
  ]);
  return { shop: loaded?.shop ?? null, customer: { codBlocked: Boolean(user?.codBlocked), failedCodCount: user?.failedCodCount ?? 0 }, now };
}

// --- drafts --------------------------------------------------------------------------

/** The conversation's current draft (newest), or a new one. */
export async function getOrCreateDraft(conv: IConversation, user: { id: string; email: string; name?: string | null }): Promise<OrderDraftData> {
  await connectDB();
  const latest = await OrderDraft.findOne({ conversationId: conv.conversationId }).sort({ seq: -1 }).lean<LeanDraft | null>();
  if (latest) return toData(latest);
  return createDraft(conv, user, 1);
}

async function createDraft(conv: IConversation, user: { id: string; email: string; name?: string | null }, seq: number, init: Partial<OrderDraftData> = {}): Promise<OrderDraftData> {
  const profile = await User.findOne({ email: user.email.toLowerCase() }).select('name phone').lean<{ name?: string; phone?: string } | null>();
  const phone = profile?.phone && /^\+?\d[\d\s-]{8,14}\d$/.test(profile.phone.trim()) ? profile.phone.trim() : undefined;
  const base = newDraft({
    id: '',
    conversationId: conv.conversationId,
    userId: user.id || user.email,
    userEmail: user.email.toLowerCase(),
    customer: { name: profile?.name || user.name || conv.customerName || 'Customer', ...(phone ? { phone } : {}) },
    partnerId: conv.partnerId,
    shopId: init.shopId,
  });
  const { id: _omit, ...data } = { ...base, ...init, conversationId: conv.conversationId, version: 0 };
  void _omit;
  try {
    const doc = await OrderDraft.create({ ...data, seq });
    return toData(doc.toObject() as LeanDraft);
  } catch (error) {
    // Another request created this seq first
    if ((error as { code?: number }).code === 11000) {
      const latest = await OrderDraft.findOne({ conversationId: conv.conversationId }).sort({ seq: -1 }).lean<LeanDraft | null>();
      if (latest) return toData(latest);
    }
    throw error;
  }
}

async function saveDraft(prev: OrderDraftData, next: OrderDraftData): Promise<OrderDraftData | null> {
  const { id, version, conversationId: _c, userId: _u, userEmail: _e, ...rest } = next;
  void _c;
  void _u;
  void _e;
  const updated = await OrderDraft.findOneAndUpdate({ _id: id, version: prev.version }, { $set: { ...rest, version: version + 1 } }, { returnDocument: 'after' }).lean<LeanDraft | null>();
  return updated ? toData(updated) : null;
}

// --- messages ------------------------------------------------------------------------

function assistantName(ctx: EngineContext, conv: IConversation): string {
  return `${ctx.shop?.name || conv.partnerName || 'Shop'} Assistant`;
}

async function postReplies(conv: IConversation, draft: OrderDraftData, ctx: EngineContext, replies: BotMessage[]): Promise<IChatMessage[]> {
  const out: IChatMessage[] = [];
  for (const r of replies) {
    const saved = await appendChatMessage({
      conversationId: conv.conversationId,
      senderType: 'ai_bot',
      senderId: 'order_assistant',
      senderName: assistantName(ctx, conv),
      body: r.text,
      metadata: { kind: 'order_bot', draftId: draft.id, ...(r.cards?.length ? { cards: r.cards } : {}), ...(r.buttons?.length ? { buttons: r.buttons } : {}) },
    });
    out.push(saved.message);
  }
  return out;
}

export interface DispatchInput {
  conv: IConversation;
  /** The signed-in customer; absent for server events (payment webhooks, job status). */
  user?: SessionUser;
  event: ChatOrderEvent;
  /** The customer message to store first (what they tapped or sent). */
  echo?: { body: string; metadata?: Record<string, unknown> };
  requestOrigin?: string;
  /** Start a new draft before handling (new_order). */
  fresh?: boolean;
}

export interface DispatchResult {
  draft: OrderDraftData;
  messages: IChatMessage[];
  handled: boolean;
}

const MAX_RETRIES = 4;

/**
 * Runs one event: engine → save (retried on a concurrent change) → messages → effects.
 */
export async function dispatch(input: DispatchInput): Promise<DispatchResult> {
  await connectDB();
  const { conv } = input;
  const messages: IChatMessage[] = [];
  if (input.echo) {
    const saved = await appendChatMessage({
      conversationId: conv.conversationId,
      senderType: 'customer',
      senderId: input.user?.id || input.user?.email || conv.customerEmail,
      senderName: input.user?.name || conv.customerName,
      body: input.echo.body,
      metadata: input.echo.metadata,
    });
    messages.push(saved.message);
  }
  let draft = await currentDraftFor(conv, input.user);
  if (input.fresh && (draft.items.length || draft.state !== 'collecting')) {
    const latest = await OrderDraft.findOne({ conversationId: conv.conversationId }).sort({ seq: -1 }).select('seq').lean<{ seq: number } | null>();
    draft = await createDraft(conv, input.user ?? { id: draft.userId, email: draft.userEmail, name: draft.customer.name }, (latest?.seq ?? 0) + 1, { shopId: draft.shopId });
  }
  const ctx = await loadContext(draft, input.event);
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const out = handleEvent(draft, input.event, ctx);
    const saved = out.draft === draft ? draft : await saveDraft(draft, out.draft);
    if (!saved) {
      draft = toData((await OrderDraft.findById(draft.id).lean<LeanDraft>())!);
      continue;
    }
    messages.push(...(await postReplies(conv, saved, ctx, out.replies)));
    let current = saved;
    for (const effect of out.effects) {
      if (effect.type === 'checkout') {
        const next = await runCheckout(conv, current, effect.method, effect.idempotencyKey, input.user, input.requestOrigin);
        messages.push(...next.messages);
        current = next.draft;
      }
    }
    return { draft: current, messages, handled: out.handled };
  }
  throw new Error('The order changed too many times at once; please try again.');
}

async function currentDraftFor(conv: IConversation, user?: SessionUser): Promise<OrderDraftData> {
  const latest = await OrderDraft.findOne({ conversationId: conv.conversationId }).sort({ seq: -1 }).lean<LeanDraft | null>();
  if (latest) return toData(latest);
  if (!user) throw new Error('No order draft in this conversation');
  return getOrCreateDraft(conv, user);
}

/** Builds the /api/checkout input from a draft (same schema, so the same validation). */
export function checkoutInputFor(draft: OrderDraftData, method: 'online' | 'cod', idempotencyKey: string, email: string): PrintCheckoutInput {
  const d = draft.delivery;
  const raw = {
    idempotencyKey,
    customerInfo: { name: draft.customer.name || 'Customer', phone: draft.customer.phone ?? '', email },
    files: draft.items.map((item) => {
      const q = toQuoteFile(item);
      return {
        receipt: item.receipt,
        pageSize: q.pageSize,
        color: q.color,
        sided: q.sided,
        copies: q.copies,
        ...(q.colorPages?.length ? { colorPages: q.colorPages } : {}),
        ...(q.service ? { service: q.service } : {}),
        ...(q.product ? { product: q.product } : {}),
        ...(q.bindingType ? { bindingType: q.bindingType } : {}),
        ...(q.lamination ? { lamination: true } : {}),
        ...(q.plasticFile ? { plasticFile: true } : {}),
        ...(item.kind === 'photo' && item.options.perSheet ? { perSheet: item.options.perSheet } : {}),
      };
    }),
    delivery:
      d.type === 'delivery'
        ? {
            type: 'delivery' as const,
            partnerId: draft.partnerId,
            ...(draft.shopId ? { shopId: draft.shopId } : {}),
            speed: d.speed,
            recipientName: d.address?.recipientName,
            recipientPhone: d.address?.recipientPhone,
            address: d.address?.address,
            landmark: d.address?.landmark,
            city: d.address?.city,
            state: d.address?.state,
            pinCode: d.address?.pinCode,
            ...(d.address?.location ? { location: d.address.location } : {}),
          }
        : {
            type: 'pickup' as const,
            partnerId: draft.partnerId,
            ...(draft.shopId ? { shopId: draft.shopId } : {}),
            ...(d.pickupPoint ? { partnerDeliveryPoint: d.pickupPoint } : {}),
            ...(d.slot ? { scheduledSlot: { date: d.slot.date, slotId: d.slot.slotId } } : {}),
          },
    paymentMethod: method,
  };
  const parsed = printCheckoutSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new CheckoutError(first?.path.includes('phone') ? 'Please send a valid phone number.' : first?.message || 'Some order details are missing.');
  }
  return parsed.data;
}

async function runCheckout(conv: IConversation, draft: OrderDraftData, method: 'online' | 'cod', idempotencyKey: string, user: SessionUser | undefined, requestOrigin = process.env.APP_BASE_URL || 'http://localhost:3000') {
  const owner: SessionUser = user ?? { id: draft.userId, email: draft.userEmail, role: 'customer', name: draft.customer.name };
  let event: ChatOrderEvent;
  try {
    const input = checkoutInputFor(draft, method, idempotencyKey, owner.email);
    const r = await createPrintCheckout(owner, input, requestOrigin, { chatConversationId: conv.conversationId });
    event = { type: 'checkout_created', result: { referenceId: r.referenceId, paymentUrl: r.paymentUrl, orderId: r.orderId, isCod: r.isCod, total: r.amounts.total, expiresAt: r.expiresAt } };
    if (r.orderId) await Conversation.updateOne({ conversationId: conv.conversationId }, { $set: { orderId: r.orderId } });
  } catch (error) {
    const status = (error as { status?: number }).status;
    const known = error instanceof CheckoutError || (typeof status === 'number' && status < 500);
    if (!known) logger.error({ err: error, draftId: draft.id }, 'chat checkout failed');
    event = { type: 'checkout_failed', reason: known && error instanceof Error ? error.message : 'Something went wrong while placing the order. Please try again in a minute.' };
  }
  return dispatch({ conv, user, event });
}

// --- free text ----------------------------------------------------------------------

/**
 * Parses free text for the order: page lists and phone numbers when the assistant asked
 * for them, then the rule-based parser, then Gemini (only for instruction-like text the
 * rules could not read, within the AI budget).
 */
export async function parseTextEvent(conv: IConversation, draft: OrderDraftData, text: string): Promise<Extract<ChatOrderEvent, { type: 'text_instruction' }>> {
  const item = draft.items.find((i) => i.id === draft.selectedItemId) ?? draft.items[draft.items.length - 1];
  const colorPages = draft.awaiting?.field === 'colorPages' ? parsePageList(text, item?.pages ?? 2000) ?? undefined : undefined;
  const rules = parseInstruction(text);
  const base = { type: 'text_instruction' as const, text, ...(colorPages ? { colorPages } : {}), ...(rules.phone ? { phone: rules.phone } : {}) };
  if (rules.changes || colorPages || (draft.awaiting?.field === 'phone' && rules.phone)) {
    return { ...base, changes: rules.changes, source: 'rules', unsupported: rules.unsupported };
  }
  if (item && looksLikeInstruction(text) && (await mayCallGemini(conv))) {
    const g = await parseWithGemini(text, { fileName: item.fileName, pages: item.pages });
    if (g.ok && (g.changes || g.unsupported.length)) {
      return { ...base, changes: g.changes, source: 'gemini', unsupported: [...new Set([...rules.unsupported, ...g.unsupported])] };
    }
  }
  return { ...base, changes: null, source: rules.unsupported.length ? 'rules' : 'none', unsupported: rules.unsupported };
}

// --- delivery -----------------------------------------------------------------------

/** Home delivery options for an address, from the same delivery logic checkout uses. */
export async function deliveryChoicesFor(draft: OrderDraftData, address: DeliveryAddress): Promise<DeliveryChoice[]> {
  const loaded = await loadPartnerShop(draft.partnerId, draft.shopId, new Date(), { withSlots: false });
  if (!loaded) return [];
  const files = draft.items.map(toQuoteFile);
  const options = await getDeliveryOptions(loaded.partner, { pinCode: address.pinCode, weightKg: parcelWeightKg(files.length ? files : [{ pages: 1, copies: 1, pageSize: 'A4' }]), location: address.location });
  const choices: DeliveryChoice[] = options.courier.map((t) => ({ speed: t.id as DeliveryChoice['speed'], label: t.label, chargePaise: Math.round(t.deliveryCharge * 100) }));
  if (options.shop) choices.unshift({ speed: 'shop', label: `Shop delivery (~${Math.round(options.shop.etaMinutes / 60) || 1} h)`, chargePaise: Math.round(options.shop.fee * 100) });
  return choices;
}

// --- view ---------------------------------------------------------------------------

export interface DraftView {
  id: string;
  state: OrderDraftData['state'];
  partnerId?: string;
  shopId?: string;
  shopName?: string;
  items: Array<Omit<OrderDraftData['items'][number], 'receipt'> & { card: ItemCard | null }>;
  selectedItemId?: string;
  delivery: OrderDraftData['delivery'];
  quote?: OrderDraftData['quote'];
  payment?: OrderDraftData['payment'];
  orderId?: string;
  awaiting: OrderDraftData['awaiting'];
  version: number;
  photoProducts: string[];
}

/** The draft as the thread shows it. Receipts never leave the server; staff don't get the payment link. */
export async function draftView(draft: OrderDraftData, role: 'customer' | 'partner'): Promise<DraftView> {
  const loaded = await loadPartnerShop(draft.partnerId, draft.shopId, new Date(), { withSlots: false });
  const shop = loaded?.shop ?? null;
  return {
    id: draft.id,
    state: draft.state,
    partnerId: draft.partnerId,
    shopId: draft.shopId,
    shopName: shop?.name,
    items: draft.items.map(({ receipt: _r, ...item }) => {
      void _r;
      return { ...item, card: shop ? buildItemCard({ ...item, receipt: '' }, shop) : null };
    }),
    selectedItemId: draft.selectedItemId,
    delivery: draft.delivery,
    quote: draft.quote,
    payment: draft.payment ? (role === 'customer' ? draft.payment : { ...draft.payment, paymentUrl: undefined }) : undefined,
    orderId: draft.orderId,
    awaiting: draft.awaiting ?? null,
    version: draft.version,
    photoProducts: shop ? capabilities(shop).photos : [],
  };
}

export async function latestDraft(conversationId: string): Promise<OrderDraftData | null> {
  await connectDB();
  const doc = await OrderDraft.findOne({ conversationId }).sort({ seq: -1 }).lean<LeanDraft | null>();
  return doc ? toData(doc) : null;
}

// --- payment & status updates ------------------------------------------------------

/**
 * Checks the open online payment of the current draft (the Payment record, kept current
 * by the webhook, callback and /api/payments/[ref] polling) and posts Paid ✓ / expired.
 */
export async function syncDraftPayment(conv: IConversation, draft: OrderDraftData): Promise<DispatchResult | null> {
  if (draft.state !== 'awaiting_payment' || draft.payment?.method !== 'online' || !draft.payment.referenceId) return null;
  const p = await Payment.findOne({ referenceId: draft.payment.referenceId }).select('status orderId amountPaid amounts expiresAt referenceId').lean<IPayment | null>();
  if (!p) return null;
  if (p.status === 'paid' || p.status === 'partially_refunded') {
    return dispatch({ conv, event: { type: 'payment_completed', orderId: p.orderId ?? draft.orderId ?? '', referenceId: p.referenceId, total: p.amountPaid ?? p.amounts.total } });
  }
  if (p.status === 'expired' || p.status === 'cancelled' || (p.status === 'created' && new Date(p.expiresAt).getTime() < Date.now() - 60_000)) {
    return dispatch({ conv, event: { type: 'payment_expired', referenceId: p.referenceId } });
  }
  return null;
}

async function draftForOrder(orderId: string): Promise<{ conv: IConversation; draft: OrderDraftData } | null> {
  await connectDB();
  const doc = await OrderDraft.findOne({ orderId }).lean<LeanDraft | null>();
  if (!doc) return null;
  const conv = await Conversation.findOne({ conversationId: doc.conversationId }).lean<IConversation | null>();
  return conv ? { conv, draft: toData(doc) } : null;
}

/** Called when an online payment settles (fulfilment). Safe to call repeatedly. */
export async function notifyChatOrderPaid(orderId: string, referenceId?: string, totalPaise?: number): Promise<void> {
  const found = await draftForOrder(orderId);
  if (!found) return;
  await dispatch({ conv: found.conv, event: { type: 'payment_completed', orderId, referenceId, total: totalPaise } });
}

/** Called where an order's status changes (job sync, shop updates, QR pickup). Posts each status once. */
export async function postChatOrderStatus(orderId: string, status: string, detail?: string): Promise<void> {
  const found = await draftForOrder(orderId);
  if (!found) return;
  await dispatch({ conv: found.conv, event: { type: 'order_status', orderId, status, ...(detail ? { detail } : {}) } });
}

/** Fire-and-forget wrapper for hooks: never throws into the caller. */
export function postChatOrderStatusSafe(orderId: string, status: string): Promise<void> {
  return postChatOrderStatus(orderId, status).catch((error) => logger.warn({ err: error, orderId, status }, 'chat order status post failed'));
}

export async function recentMessages(conversationId: string, since: Date): Promise<IChatMessage[]> {
  return ChatMessage.find({ conversationId, createdAt: { $gte: since } }).sort({ createdAt: 1 }).lean<IChatMessage[]>();
}

export interface DraftSummary {
  draftId: string;
  state: OrderDraftData['state'];
  items: Array<{ fileName: string; pages: number; summary: string }>;
  delivery: string;
  total?: number; // paise
  orderId?: string;
  paymentMethod?: 'online' | 'cod';
}

/** Current draft of each conversation, summarised for chat lists (staff inbox, /chat). */
export async function draftSummaries(conversationIds: string[]): Promise<Map<string, DraftSummary>> {
  const out = new Map<string, DraftSummary>();
  if (!conversationIds.length) return out;
  const rows = await OrderDraft.aggregate<LeanDraft>([
    { $match: { conversationId: { $in: conversationIds } } },
    { $sort: { conversationId: 1, seq: -1 } },
    { $group: { _id: '$conversationId', doc: { $first: '$$ROOT' } } },
    { $replaceRoot: { newRoot: '$doc' } },
  ]);
  for (const row of rows) {
    const d = toData(row);
    out.set(d.conversationId, {
      draftId: d.id,
      state: d.state,
      items: d.items.map((i) => ({ fileName: i.fileName, pages: i.pages, summary: itemSummary(i) })),
      delivery: deliveryLabel(d, null),
      total: d.payment?.total ?? d.quote?.total,
      orderId: d.orderId,
      paymentMethod: d.payment?.method,
    });
  }
  return out;
}
