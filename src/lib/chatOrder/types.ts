/**
 * Chat ordering: the channel-agnostic contract.
 *
 * An order draft is built in a conversation by events (a button tap, a file, a text
 * instruction, a payment result). The engine (engine.ts) is a pure function
 *
 *   handleEvent(draft, event, ctx) -> { draft, replies: BotMessage[], effects, handled }
 *
 * and knows nothing about HTTP, React or WhatsApp. A channel adapter:
 *   - turns its input into ChatOrderEvents (the website posts them to
 *     /api/chat/order/[conversationId]/events; a WhatsApp adapter would map interactive
 *     reply ids back to the button's event),
 *   - shows BotMessages (text + cards + up to N buttons; WhatsApp: text + reply buttons
 *     or a list message, cards rendered as text),
 *   - runs effects (checkout) through the shared service (service.ts) and feeds the
 *     result back as another event.
 *
 * Prices are never taken from an event: quotes come from src/lib/payments/quote.ts with the
 * shop's pricing in ctx, and the order is created by the same createPrintCheckout as
 * /api/checkout, which prices it again from server data.
 *
 * Pure module (types only): safe in the browser.
 */
import type { BindingType, ColorMode, FileProductId, PageSize, Sided } from '@/lib/payments/quote';

export type DraftState = 'collecting' | 'quoted' | 'awaiting_payment' | 'paid' | 'cancelled';

export interface DraftItemOptions {
  pageSize: PageSize;
  color: ColorMode;
  /** 1-based pages printed in colour when color is 'mixed'. */
  colorPages?: number[];
  sided: Sided;
  copies: number;
  /** Set = bind with this type (checkout service 'binding'). */
  bindingType?: BindingType;
  lamination?: boolean;
  plasticFile?: boolean;
  /** Photo products only. */
  perSheet?: number;
}

export interface DraftItem {
  id: string;
  kind: 'document' | 'photo';
  /** Server-signed UploadReceipt (src/lib/uploads/receipt.ts); verified when added and at checkout. */
  receipt: string;
  fileName: string;
  pages: number;
  mime?: string;
  product: FileProductId;
  options: DraftItemOptions;
}

export interface DeliveryAddress {
  recipientName: string;
  recipientPhone: string;
  address: string;
  city: string;
  state: string;
  pinCode: string;
  landmark?: string;
  location?: { lat: number; lng: number };
}

/** A home-delivery choice the server computed (src/lib/delivery/options.ts). */
export interface DeliveryChoice {
  speed: 'standard' | 'express' | 'sameday' | 'shop';
  label: string;
  chargePaise: number;
}

export interface DraftDelivery {
  type: 'pickup' | 'delivery';
  /** Pickup at one of the partner's delivery points (Partner.deliveryPoints[].name); absent = at the shop. */
  pickupPoint?: string;
  slot?: { date: string; slotId: string; label: string };
  address?: DeliveryAddress;
  /** Server-computed options for the address; the customer picks one. */
  choices?: DeliveryChoice[];
  speed?: DeliveryChoice['speed'];
  chargePaise?: number;
}

export interface QuoteLineView {
  label: string;
  amount: number; // paise
}

export interface DraftQuote {
  /** Increases with every quote; payment buttons carry it so a stale card can't pay. */
  version: number;
  files: Array<{ itemId: string; name: string; amount: number; lines: QuoteLineView[] }>;
  delivery: number;
  subtotal: number;
  fee: number;
  total: number;
  cod: { eligible: boolean; reason?: string; cashFee: number; total: number };
  createdAt: string;
}

export interface DraftPayment {
  method: 'online' | 'cod';
  /** Checkout attempts; part of the idempotency key, bumped when a link expires. */
  attempt: number;
  referenceId?: string;
  paymentUrl?: string;
  orderId?: string;
  total?: number; // paise, from checkout
  paidAt?: string;
  expiresAt?: string;
}

/** What the engine may ask for next from free text. */
export type Awaiting = { field: 'colorPages'; itemId: string } | { field: 'phone' } | null;

export interface OrderDraftData {
  id: string;
  conversationId: string;
  userId: string;
  userEmail: string;
  partnerId?: string;
  shopId?: string;
  state: DraftState;
  items: DraftItem[];
  selectedItemId?: string;
  delivery: DraftDelivery;
  quote?: DraftQuote;
  payment?: DraftPayment;
  orderId?: string;
  customer: { name: string; phone?: string };
  awaiting?: Awaiting;
  quoteSeq: number;
  /** Order statuses already announced in the thread (each once). */
  statusPosted: string[];
  version: number;
}

// --- Events --------------------------------------------------------------------

/** Option changes for one item, from chips or parsed text. All fields optional. */
export interface OptionChanges {
  color?: ColorMode;
  colorPages?: number[];
  sided?: Sided;
  copies?: number;
  copiesDelta?: number;
  pageSize?: PageSize;
  /** 'none' removes binding; 'any' = the shop's default binding type. */
  binding?: BindingType | 'none' | 'any';
  lamination?: boolean;
  plasticFile?: boolean;
  perSheet?: number;
}

/** A verified upload (the service checks the receipt before the engine sees it). */
export interface VerifiedFile {
  receipt: string;
  name: string;
  pages: number;
  estimated: boolean;
  mime?: string;
}

export type ChatOrderEvent =
  | { type: 'start' }
  | { type: 'shop_selected' }
  | { type: 'file_added'; file: VerifiedFile }
  | { type: 'photo_added'; file: VerifiedFile; product: Extract<FileProductId, 'passport_photo' | 'id_card_copy' | 'mini_prints'>; perSheet: number }
  | { type: 'select_item'; itemId: string }
  | { type: 'remove_item'; itemId: string }
  | { type: 'option_set'; itemId?: string; changes: OptionChanges }
  /** Free text after parsing (rules first, then Gemini). Unparsed text has changes = null. */
  | { type: 'text_instruction'; text: string; changes: OptionChanges | null; source: 'rules' | 'gemini' | 'none'; unsupported?: string[]; colorPages?: number[]; phone?: string }
  | { type: 'delivery_set'; delivery: { type: 'pickup'; pickupPoint?: string } }
  | { type: 'slot_set'; date: string; slotId: string }
  | { type: 'home_delivery_set'; address: DeliveryAddress; choices: DeliveryChoice[] }
  | { type: 'delivery_speed_set'; speed: DeliveryChoice['speed'] }
  | { type: 'confirm_quote' }
  | { type: 'edit_order' }
  | { type: 'choose_payment'; method: 'online' | 'cod'; quoteVersion: number }
  | { type: 'checkout_created'; result: { referenceId: string; paymentUrl: string; orderId?: string; isCod?: boolean; total: number; expiresAt?: string } }
  | { type: 'checkout_failed'; reason: string }
  | { type: 'payment_completed'; referenceId?: string; orderId: string; total?: number }
  | { type: 'payment_expired'; referenceId: string }
  | { type: 'order_status'; orderId: string; status: string; detail?: string }
  | { type: 'cancel' }
  | { type: 'new_order' };

export type ChatOrderEventType = ChatOrderEvent['type'];

/** Events a customer's client may send directly. The rest come from the server. */
export const CLIENT_EVENT_TYPES = [
  'start',
  'select_item',
  'remove_item',
  'option_set',
  'delivery_set',
  'slot_set',
  'delivery_speed_set',
  'confirm_quote',
  'edit_order',
  'choose_payment',
  'cancel',
  'new_order',
] as const satisfies readonly ChatOrderEventType[];

// --- Bot messages ----------------------------------------------------------------

/** Things only the client can do (open a picker, a window). WhatsApp: a text hint instead. */
export type ClientAction =
  | { type: 'upload_file' }
  | { type: 'take_photo' }
  | { type: 'photo_sheet'; product?: 'passport_photo' | 'id_card_copy' | 'mini_prints' }
  | { type: 'choose_shop' }
  | { type: 'home_delivery_form' }
  | { type: 'open_payment'; url: string; referenceId: string }
  | { type: 'open_link'; url: string };

export interface BotButton {
  id: string;
  label: string;
  /** Sent back to the engine when tapped. */
  event?: ChatOrderEvent;
  action?: ClientAction;
  selected?: boolean;
  style?: 'primary' | 'secondary' | 'danger';
}

export interface OptionChip {
  label: string;
  selected: boolean;
  changes: OptionChanges;
}

export interface ItemCard {
  type: 'item';
  itemId: string;
  kind: DraftItem['kind'];
  fileName: string;
  pages: number;
  summary: string;
  groups: Array<{ key: string; label: string; chips: OptionChip[] }>;
  copies: { value: number; min: number; max: number; label: string };
}

export type BotCard =
  | ItemCard
  | { type: 'products'; products: Array<{ id: string; label: string; fromPrice: number; unit: string; category: string }> }
  | { type: 'quote'; quote: DraftQuote; deliveryLabel: string }
  | { type: 'payment'; status: 'pending' | 'paid' | 'cod_placed' | 'expired'; method: 'online' | 'cod'; total: number; referenceId?: string; orderId?: string; paymentUrl?: string }
  | { type: 'order_status'; orderId: string; status: string; label: string; detail?: string };

export interface BotMessage {
  text: string;
  cards?: BotCard[];
  buttons?: BotButton[];
}

/** Side effects the engine asks the channel-agnostic service to run. */
export type EngineEffect = { type: 'checkout'; method: 'online' | 'cod'; idempotencyKey: string };

export interface EngineResult {
  draft: OrderDraftData;
  replies: BotMessage[];
  effects: EngineEffect[];
  /** False when the event meant nothing to the order (e.g. small talk): let the support assistant answer. */
  handled: boolean;
}

// --- views for clients ------------------------------------------------------------

/** The draft as a thread shows it (no receipts; staff get no payment link). */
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


export interface DraftSummary {
  draftId: string;
  state: OrderDraftData['state'];
  items: Array<{ fileName: string; pages: number; summary: string }>;
  delivery: string;
  total?: number; // paise
  orderId?: string;
  paymentMethod?: 'online' | 'cod';
}

