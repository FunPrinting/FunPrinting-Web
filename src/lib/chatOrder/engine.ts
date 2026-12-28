/**
 * The chat order assistant: a pure state machine over an order draft.
 *
 *   handleEvent(draft, event, ctx) -> { draft, replies, effects, handled }
 *
 * States: collecting → quoted → awaiting_payment → paid, or cancelled.
 *   collecting        files and options are added and changed
 *   quoted            the price is shown (quote.ts); any change goes back to collecting
 *   awaiting_payment  checkout ran: a Razorpay link is open, or a Cash on Pickup order waits
 *   paid              the online payment settled (Cash on Pickup orders are paid at pickup)
 *
 * Every option is checked with isOptionAllowed against the shop (the same check checkout
 * makes). Prices come only from quotePrintOrder with the shop's pricing in ctx; checkout
 * prices the order again from the database. No I/O here: see service.ts for the adapter
 * that loads ctx, stores drafts and messages, and runs effects.
 */
import {
  catalogForPartner,
  defaultBindingType,
  isOptionAllowed,
  resolveServicesOffered,
  printableSizes,
  type CatalogPartner,
  type CatalogProduct,
} from '@/lib/catalog';
import { evaluateCodEligibility, type PartnerCodConfig } from '@/lib/cod';
import { paiseToRupees, rupeesToPaise, withProcessingFee } from '@/lib/payments/money';
import {
  isPhotoProduct,
  MAX_COPIES,
  printProductFor,
  quotePrintOrder,
  QuoteError,
  type BindingType,
  type PartnerPricing,
  type QuoteFile,
} from '@/lib/payments/quote';
import { statusInfo } from '@/lib/orderStatus';
import type {
  BotButton,
  BotMessage,
  ChatOrderEvent,
  DraftItem,
  DraftItemOptions,
  DraftQuote,
  EngineEffect,
  EngineResult,
  ItemCard,
  OptionChanges,
  OrderDraftData,
} from '@/lib/chatOrder/types';

export interface SlotChoice {
  date: string;
  slotId: string;
  label: string;
  dayLabel: string;
}

export interface EngineShop {
  partnerId: string;
  shopId?: string;
  name: string;
  /** The partner as the catalogue sees it at this shop (shopCatalogPartner). */
  catalog: CatalogPartner;
  /** checkoutPartnerPricing(partner.pricing). */
  pricing: PartnerPricing;
  pickupPoints: string[];
  /** Bookable pickup slots, by target: '' = at the shop, else the pickup point name. */
  slots: Record<string, SlotChoice[]>;
  cod?: Partial<PartnerCodConfig> | null;
  offersDelivery: boolean;
}

export interface EngineContext {
  shop: EngineShop | null;
  customer: { codBlocked: boolean; failedCodCount: number };
  now: Date;
}

const MAX_ITEMS = 20;

export function rupees(paise: number): string {
  const r = paiseToRupees(paise);
  return `₹${Number.isInteger(r) ? r : r.toFixed(2)}`;
}

const COLOR_LABEL = { bw: 'B&W', color: 'Colour', mixed: 'Mixed colour' } as const;
const SIDED_LABEL = { single: 'Single-sided', double: 'Double-sided' } as const;
const BINDING_LABEL: Record<BindingType, string> = { spiral: 'Spiral binding', perfect: 'Perfect binding', staple: 'Stapled' };
const PHOTO_LABEL = { passport_photo: 'Passport photos', id_card_copy: 'ID card copy', mini_prints: 'Mini prints' } as const;

// --- capabilities ----------------------------------------------------------------

interface Capabilities {
  products: CatalogProduct[];
  sizes: Array<'A4' | 'A3' | 'Legal'>;
  colors: Array<'bw' | 'color' | 'mixed'>;
  sides: Array<'single' | 'double'>;
  bindings: BindingType[];
  lamination: boolean;
  plasticFile: boolean;
  photos: Array<'passport_photo' | 'id_card_copy' | 'mini_prints'>;
}

export function capabilities(shop: EngineShop): Capabilities {
  const products = catalogForPartner(shop.catalog);
  const has = (id: string) => products.some((p) => p.id === id);
  const s = resolveServicesOffered(shop.catalog.servicesOffered, shop.catalog.supportedPrinters);
  const sizes = printableSizes(s.printing.maxPaperSize).filter((size) => has(printProductFor(size)));
  const print = products.find((p) => p.category === 'document');
  const choice = (key: string) => {
    const o = print?.options.find((x) => x.key === key);
    return o && o.type === 'choice' ? o.choices.map((c) => c.value) : [];
  };
  return {
    products,
    sizes,
    colors: choice('color') as Capabilities['colors'],
    sides: choice('sided') as Capabilities['sides'],
    bindings: (['spiral', 'perfect', 'staple'] as BindingType[]).filter((t) => has(`binding_${t}`)),
    lamination: has('lamination'),
    plasticFile: has('plastic_file'),
    photos: (['passport_photo', 'id_card_copy', 'mini_prints'] as const).filter((id) => has(id)),
  };
}

export function capabilitySummary(shop: EngineShop): string {
  const c = capabilities(shop);
  if (!c.sizes.length && !c.photos.length) return `${shop.name} is not taking print orders right now.`;
  const parts: string[] = [];
  if (c.sizes.length) {
    parts.push(c.colors.filter((x) => x !== 'mixed').map((x) => COLOR_LABEL[x]).join(' and ') || 'printing');
    parts.push(c.sides.includes('double') ? 'single or double-sided' : 'single-sided only');
    parts.push(c.sizes.join('/'));
  }
  if (c.bindings.length) parts.push(c.bindings.map((b) => BINDING_LABEL[b].toLowerCase()).join(', '));
  if (c.lamination) parts.push('lamination');
  if (c.plasticFile) parts.push('plastic files');
  if (c.photos.length) parts.push(c.photos.map((p) => PHOTO_LABEL[p].toLowerCase()).join(', '));
  return `${shop.name} can do: ${parts.join(', ')}.`;
}

// --- items -----------------------------------------------------------------------

function nextItemId(draft: OrderDraftData): string {
  const max = draft.items.reduce((m, it) => Math.max(m, Number(it.id.replace(/^f/, '')) || 0), 0);
  return `f${max + 1}`;
}

function catalogOptions(item: Pick<DraftItem, 'product' | 'kind'>, o: DraftItemOptions) {
  return {
    product: item.product,
    pageSize: o.pageSize,
    color: o.color,
    sided: o.sided,
    service: o.bindingType ? ('binding' as const) : undefined,
    bindingType: o.bindingType,
    lamination: o.lamination || undefined,
    plasticFile: o.plasticFile || undefined,
    perSheet: o.perSheet,
  };
}

export function itemSummary(item: DraftItem): string {
  const o = item.options;
  if (item.kind === 'photo') {
    const label = isPhotoProduct(item.product) ? PHOTO_LABEL[item.product] : 'Photos';
    return `${label} · ${o.perSheet ?? ''} per sheet · ${o.copies} ${o.copies === 1 ? 'sheet' : 'sheets'}`;
  }
  const parts: string[] = [o.color === 'mixed' ? `Colour pages ${formatPages(o.colorPages ?? [])}` : COLOR_LABEL[o.color], SIDED_LABEL[o.sided], o.pageSize, `${o.copies} ${o.copies === 1 ? 'copy' : 'copies'}`];
  if (o.bindingType) parts.push(BINDING_LABEL[o.bindingType]);
  if (o.lamination) parts.push('Laminated');
  if (o.plasticFile) parts.push('Plastic file');
  return parts.join(' · ');
}

export function formatPages(pages: number[]): string {
  if (!pages.length) return '(none yet)';
  const out: string[] = [];
  let start = pages[0];
  let prev = pages[0];
  for (const p of [...pages.slice(1), Infinity]) {
    if (p === prev + 1) {
      prev = p;
      continue;
    }
    out.push(start === prev ? String(start) : `${start}-${prev}`);
    start = p;
    prev = p;
  }
  return out.join(', ');
}

/** The tappable card for one item: only choices the shop offers. */
export function buildItemCard(item: DraftItem, shop: EngineShop): ItemCard {
  const c = capabilities(shop);
  const o = item.options;
  const groups: ItemCard['groups'] = [];
  if (item.kind === 'document') {
    if (c.colors.length > 1) {
      groups.push({ key: 'color', label: 'Colour', chips: c.colors.map((v) => ({ label: COLOR_LABEL[v], selected: o.color === v, changes: { color: v } })) });
    }
    if (c.sides.length > 1) {
      groups.push({ key: 'sided', label: 'Sides', chips: c.sides.map((v) => ({ label: v === 'single' ? '1-sided' : '2-sided', selected: o.sided === v, changes: { sided: v } })) });
    }
    if (c.sizes.length > 1) {
      groups.push({ key: 'pageSize', label: 'Size', chips: c.sizes.map((v) => ({ label: v, selected: o.pageSize === v, changes: { pageSize: v } })) });
    }
    if (c.bindings.length) {
      groups.push({
        key: 'binding',
        label: 'Binding',
        chips: [
          { label: 'None', selected: !o.bindingType, changes: { binding: 'none' } },
          ...c.bindings.map((b) => ({ label: b === 'staple' ? 'Staple' : b === 'spiral' ? 'Spiral' : 'Perfect', selected: o.bindingType === b, changes: { binding: b } as OptionChanges })),
        ],
      });
    }
    const extras: ItemCard['groups'][number]['chips'] = [];
    if (c.lamination) extras.push({ label: 'Lamination', selected: Boolean(o.lamination), changes: { lamination: !o.lamination } });
    if (c.plasticFile) extras.push({ label: 'Plastic file', selected: Boolean(o.plasticFile), changes: { plasticFile: !o.plasticFile } });
    if (extras.length) groups.push({ key: 'extras', label: 'Extras', chips: extras });
  } else {
    const product = c.products.find((p) => p.id === item.product);
    const per = product?.options.find((x) => x.key === 'perSheet');
    if (per && per.type === 'choice' && per.choices.length > 1) {
      groups.push({ key: 'perSheet', label: 'Per sheet', chips: per.choices.map((ch) => ({ label: String(ch.value), selected: o.perSheet === ch.value, changes: { perSheet: Number(ch.value) } })) });
    }
  }
  return {
    type: 'item',
    itemId: item.id,
    kind: item.kind,
    fileName: item.fileName,
    pages: item.pages,
    summary: itemSummary(item),
    groups,
    copies: { value: o.copies, min: 1, max: MAX_COPIES, label: item.kind === 'photo' ? 'Sheets' : 'Copies' },
  };
}

type Applied = { ok: true; options: DraftItemOptions; product: DraftItem['product'] } | { ok: false; reason: string };

/** Applies option changes to an item and checks the shop offers the result. */
export function applyChanges(item: DraftItem, changes: OptionChanges, shop: EngineShop): Applied {
  const o: DraftItemOptions = { ...item.options };
  let product = item.product;
  if (item.kind === 'photo') {
    const docOnly = changes.color || changes.sided || changes.pageSize || (changes.binding && changes.binding !== 'none') || changes.lamination || changes.plasticFile;
    if (docOnly) return { ok: false, reason: 'Photo sheets are printed in colour on A4; binding, lamination and plastic files are only for documents.' };
  }
  if (changes.copies !== undefined) o.copies = changes.copies;
  if (changes.copiesDelta) o.copies = o.copies + changes.copiesDelta;
  if (!Number.isInteger(o.copies) || o.copies < 1 || o.copies > MAX_COPIES) {
    return { ok: false, reason: `Copies must be between 1 and ${MAX_COPIES}.` };
  }
  if (changes.perSheet !== undefined) o.perSheet = changes.perSheet;
  if (changes.color) {
    o.color = changes.color;
    if (changes.color !== 'mixed') delete o.colorPages;
  }
  if (changes.colorPages) {
    const pages = changes.colorPages.filter((p) => Number.isInteger(p) && p >= 1 && p <= item.pages);
    if (!pages.length) return { ok: false, reason: `“${item.fileName}” has ${item.pages} ${item.pages === 1 ? 'page' : 'pages'}; choose colour pages between 1 and ${item.pages}.` };
    o.color = 'mixed';
    o.colorPages = [...new Set(pages)].sort((a, b) => a - b);
  }
  if (changes.sided) o.sided = changes.sided;
  if (changes.pageSize) {
    o.pageSize = changes.pageSize;
    product = printProductFor(changes.pageSize);
  }
  if (changes.binding === 'none') delete o.bindingType;
  else if (changes.binding === 'any') {
    const t = defaultBindingType(shop.catalog);
    if (!t) return { ok: false, reason: `${shop.name} does not offer binding.` };
    o.bindingType = t;
  } else if (changes.binding) o.bindingType = changes.binding;
  if (changes.lamination !== undefined) o.lamination = changes.lamination || undefined;
  if (changes.plasticFile !== undefined) o.plasticFile = changes.plasticFile || undefined;
  const check = isOptionAllowed(shop.catalog, catalogOptions({ product, kind: item.kind }, o));
  if (!check.ok) return { ok: false, reason: check.reason };
  return { ok: true, options: o, product };
}

function defaultDocumentItem(draft: OrderDraftData, file: { receipt: string; name: string; pages: number; mime?: string }, shop: EngineShop): DraftItem | { error: string } {
  const c = capabilities(shop);
  if (!c.sizes.length) return { error: `${shop.name} isn't taking document print orders right now.` };
  const size = c.sizes.includes('A4') ? 'A4' : c.sizes[0];
  const color = c.colors.includes('bw') ? 'bw' : c.colors[0];
  if (!color) return { error: `${shop.name} isn't taking document print orders right now.` };
  return {
    id: nextItemId(draft),
    kind: 'document',
    receipt: file.receipt,
    fileName: file.name,
    pages: file.pages,
    mime: file.mime,
    product: printProductFor(size),
    options: { pageSize: size, color, sided: 'single', copies: 1 },
  };
}

// --- quote -------------------------------------------------------------------------

export function toQuoteFile(item: DraftItem): QuoteFile {
  const o = item.options;
  if (item.kind === 'photo') {
    return { name: item.fileName, pages: item.pages, pageSize: 'A4', color: 'color', sided: 'single', copies: o.copies, product: item.product };
  }
  return {
    name: item.fileName,
    pages: item.pages,
    pageSize: o.pageSize,
    color: o.color,
    sided: o.sided,
    copies: o.copies,
    colorPages: o.color === 'mixed' ? o.colorPages : undefined,
    service: o.bindingType ? 'binding' : undefined,
    bindingType: o.bindingType,
    lamination: o.lamination,
    plasticFile: o.plasticFile,
    product: item.product,
  };
}

/** Prices the draft with the shop's real rates (quote.ts) and checks Cash on Pickup (cod.ts). */
export function priceDraft(draft: OrderDraftData, ctx: EngineContext & { shop: EngineShop }): DraftQuote {
  const quote = quotePrintOrder({
    files: draft.items.map(toQuoteFile),
    partnerPricing: ctx.shop.pricing,
    deliveryChargePaise: draft.delivery.type === 'delivery' ? draft.delivery.chargePaise ?? 0 : 0,
  });
  const totals = withProcessingFee(quote.subtotal);
  const cod = evaluateCodEligibility({
    deliveryType: draft.delivery.type,
    pickupPointName: draft.delivery.pickupPoint,
    subtotalRupees: paiseToRupees(quote.subtotal),
    partnerCod: ctx.shop.cod,
    userCodBlocked: ctx.customer.codBlocked,
    failedCodCount: ctx.customer.failedCodCount,
  });
  const cashFee = rupeesToPaise(cod.cashFee);
  return {
    version: draft.quoteSeq + 1,
    files: quote.files.map((f, i) => ({ itemId: draft.items[i].id, name: f.name, amount: f.amount, lines: f.lines })),
    delivery: quote.delivery,
    subtotal: totals.subtotal,
    fee: totals.fee,
    total: totals.total,
    cod: cod.eligible ? { eligible: true, cashFee, total: quote.subtotal + cashFee } : { eligible: false, reason: cod.reason, cashFee, total: quote.subtotal + cashFee },
    createdAt: ctx.now.toISOString(),
  };
}

export function deliveryLabel(draft: OrderDraftData, shop: EngineShop | null): string {
  const d = draft.delivery;
  if (d.type === 'delivery') {
    const choice = d.choices?.find((c) => c.speed === d.speed);
    return `Home delivery${choice ? ` (${choice.label})` : ''}${d.address ? ` to ${d.address.city} ${d.address.pinCode}` : ''}`;
  }
  const where = d.pickupPoint ? `Pickup at ${d.pickupPoint}` : `Pickup at ${shop?.name ?? 'the shop'}`;
  return d.slot ? `${where}, ${d.slot.label}` : where;
}

// --- engine ------------------------------------------------------------------------

const btn = (id: string, label: string, event?: ChatOrderEvent, extra: Partial<BotButton> = {}): BotButton => ({ id, label, ...(event ? { event } : {}), ...extra });

function afterItemButtons(draft: OrderDraftData, shop: EngineShop): BotButton[] {
  const out: BotButton[] = [btn('get_price', 'Get price', { type: 'confirm_quote' }, { style: 'primary' }), btn('add_file', 'Add another file', undefined, { action: { type: 'upload_file' } })];
  if (shop.pickupPoints.length || shop.offersDelivery || Object.values(shop.slots).some((s) => s.length)) {
    out.push(btn('delivery', 'Pickup & delivery', { type: 'delivery_set', delivery: { type: 'pickup', pickupPoint: draft.delivery.pickupPoint } }));
  }
  return out;
}

function greeting(shop: EngineShop | null): BotMessage {
  if (!shop) {
    return {
      text: 'Hi! I’ll help you place a print order right here. Which print shop should print it?',
      buttons: [btn('choose_shop', 'Choose a shop', undefined, { action: { type: 'choose_shop' }, style: 'primary' })],
    };
  }
  const c = capabilities(shop);
  const buttons: BotButton[] = [];
  if (c.sizes.length) buttons.push(btn('upload', '📎 Send a document', undefined, { action: { type: 'upload_file' }, style: 'primary' }));
  for (const p of c.photos) buttons.push(btn(`photo_${p}`, PHOTO_LABEL[p], undefined, { action: { type: 'photo_sheet', product: p } }));
  buttons.push(btn('change_shop', 'Change shop', undefined, { action: { type: 'choose_shop' } }));
  return {
    text: `Hi! I’m the ${shop.name} order assistant. Send a PDF, Word file or photo and tell me how to print it, e.g. “2 copies colour, spiral”. What do you want to print?`,
    cards: [
      {
        type: 'products',
        // What to print; binding, lamination and plastic files are options on each file
        products: c.products.filter((p) => p.category !== 'finishing').map((p) => ({ id: p.id, label: p.label, fromPrice: p.fromPrice, unit: p.unit, category: p.category })),
      },
    ],
    buttons,
  };
}

function locked(draft: OrderDraftData): BotMessage | null {
  if (draft.state === 'awaiting_payment' || draft.state === 'paid') {
    return {
      text: draft.state === 'paid' ? 'This order is already paid, so it can’t be changed. Start a new order for more prints.' : 'This order is waiting for payment, so it can’t be changed now. You can start a new order.',
      buttons: [btn('new_order', 'New order', { type: 'new_order' })],
    };
  }
  if (draft.state === 'cancelled') {
    return { text: 'This order was cancelled.', buttons: [btn('new_order', 'New order', { type: 'new_order' })] };
  }
  return null;
}

/** Any change to a quoted order drops the quote. */
function unquote(draft: OrderDraftData): OrderDraftData {
  if (draft.state !== 'quoted') return draft;
  return { ...draft, state: 'collecting', quote: undefined };
}

function result(draft: OrderDraftData, replies: BotMessage[], effects: EngineEffect[] = [], handled = true): EngineResult {
  return { draft, replies, effects, handled };
}

function slotButtons(draft: OrderDraftData, shop: EngineShop): BotButton[] {
  const slots = shop.slots[draft.delivery.pickupPoint ?? ''] ?? [];
  return slots.slice(0, 6).map((s) =>
    btn(`slot_${s.date}_${s.slotId}`, `${s.dayLabel} ${s.label}`, { type: 'slot_set', date: s.date, slotId: s.slotId }, { selected: draft.delivery.slot?.date === s.date && draft.delivery.slot?.slotId === s.slotId })
  );
}

function selectedItem(draft: OrderDraftData, itemId?: string): DraftItem | undefined {
  const id = itemId ?? draft.selectedItemId;
  return draft.items.find((i) => i.id === id) ?? draft.items[draft.items.length - 1];
}

function changeItem(draft: OrderDraftData, itemId: string | undefined, changes: OptionChanges, shop: EngineShop, echo: string | null): EngineResult {
  const item = selectedItem(draft, itemId);
  if (!item) {
    return result(draft, [{ text: 'Send the file you want printed first, then tell me how to print it.', buttons: [btn('upload', '📎 Send a document', undefined, { action: { type: 'upload_file' } })] }]);
  }
  const applied = applyChanges(item, changes, shop);
  if (!applied.ok) {
    return result(draft, [{ text: `Sorry, ${lowerFirst(applied.reason)} ${capabilitySummary(shop)}` }]);
  }
  const updated: DraftItem = { ...item, options: applied.options, product: applied.product };
  const wasQuoted = draft.state === 'quoted';
  let next: OrderDraftData = unquote({ ...draft, items: draft.items.map((i) => (i.id === item.id ? updated : i)), selectedItemId: item.id });
  const replies: BotMessage[] = [];
  if (updated.options.color === 'mixed' && !updated.options.colorPages?.length) {
    next = { ...next, awaiting: { field: 'colorPages', itemId: item.id } };
    replies.push({ text: `Which pages of “${item.fileName}” should be in colour? Reply with page numbers, e.g. 1-3, 7. The rest print in B&W.` });
    return result(next, replies);
  }
  if (next.awaiting?.field === 'colorPages' && next.awaiting.itemId === item.id) next = { ...next, awaiting: null };
  const card = buildItemCard(updated, shop);
  replies.push({
    text: `${echo ?? 'Updated'}: ${card.summary}.${wasQuoted ? ' The price will be recalculated.' : ''}${echo ? ' Looks right?' : ''}`,
    cards: [card],
    buttons: afterItemButtons(next, shop),
  });
  return result(next, replies);
}

function lowerFirst(s: string): string {
  return s ? s[0].toLowerCase() + s.slice(1) : s;
}

function quoteReply(draft: OrderDraftData, shop: EngineShop): BotMessage {
  const q = draft.quote!;
  const buttons: BotButton[] = [btn('pay_online', `Pay ${rupees(q.total)}`, { type: 'choose_payment', method: 'online', quoteVersion: q.version }, { style: 'primary' })];
  if (q.cod.eligible) buttons.push(btn('pay_cod', `Cash on pickup ${rupees(q.cod.total)}`, { type: 'choose_payment', method: 'cod', quoteVersion: q.version }));
  buttons.push(btn('edit', 'Change something', { type: 'edit_order' }));
  const codNote = !q.cod.eligible && shop.cod?.enabled && q.cod.reason ? ` ${q.cod.reason}` : '';
  return {
    text: `Here’s your price from ${shop.name}: ${rupees(q.total)} including the ${rupees(q.fee)} online payment fee.${codNote}`,
    cards: [{ type: 'quote', quote: q, deliveryLabel: deliveryLabel(draft, shop) }],
    buttons,
  };
}

function confirmQuote(draft: OrderDraftData, ctx: EngineContext & { shop: EngineShop }): EngineResult {
  const lock = locked(draft);
  if (lock) return result(draft, [lock]);
  if (!draft.items.length) {
    return result(draft, [{ text: 'Send a file first and I’ll work out the price.', buttons: [btn('upload', '📎 Send a document', undefined, { action: { type: 'upload_file' } })] }]);
  }
  const mixed = draft.items.find((i) => i.options.color === 'mixed' && !i.options.colorPages?.length);
  if (mixed) {
    return result({ ...draft, awaiting: { field: 'colorPages', itemId: mixed.id } }, [{ text: `Which pages of “${mixed.fileName}” should be in colour? Reply with page numbers, e.g. 1-3, 7.` }]);
  }
  if (draft.delivery.type === 'delivery' && !draft.delivery.speed) {
    return result(draft, [{ text: 'Choose how it should be delivered first.', buttons: deliverySpeedButtons(draft) }]);
  }
  if (!draft.customer.phone) {
    return result({ ...draft, awaiting: { field: 'phone' } }, [{ text: `What’s your phone number? ${ctx.shop.name} uses it if there’s a problem with your order.` }]);
  }
  let quote: DraftQuote;
  try {
    quote = priceDraft(draft, ctx);
  } catch (error) {
    if (error instanceof QuoteError) return result(draft, [{ text: `I couldn’t price this order: ${lowerFirst(error.message)}` }]);
    throw error;
  }
  const next: OrderDraftData = { ...draft, state: 'quoted', quote, quoteSeq: quote.version, awaiting: null };
  return result(next, [quoteReply(next, ctx.shop)]);
}

function deliverySpeedButtons(draft: OrderDraftData): BotButton[] {
  return (draft.delivery.choices ?? []).map((c) =>
    btn(`speed_${c.speed}`, `${c.label} ${rupees(c.chargePaise)}`, { type: 'delivery_speed_set', speed: c.speed }, { selected: draft.delivery.speed === c.speed })
  );
}

function deliveryReply(draft: OrderDraftData, shop: EngineShop): BotMessage {
  const buttons: BotButton[] = [btn('at_shop', `At ${shop.name}`, { type: 'delivery_set', delivery: { type: 'pickup' } }, { selected: draft.delivery.type === 'pickup' && !draft.delivery.pickupPoint })];
  for (const p of shop.pickupPoints.slice(0, 5)) {
    buttons.push(btn(`point_${p}`, p, { type: 'delivery_set', delivery: { type: 'pickup', pickupPoint: p } }, { selected: draft.delivery.pickupPoint === p }));
  }
  if (shop.offersDelivery) buttons.push(btn('home', 'Home delivery', undefined, { action: { type: 'home_delivery_form' }, selected: draft.delivery.type === 'delivery' }));
  const slots = draft.delivery.type === 'pickup' ? slotButtons(draft, shop) : [];
  return {
    text: `${deliveryLabel(draft, shop)}.${slots.length ? ' Pick a time slot if you like:' : ''}`,
    buttons: [...buttons, ...slots, btn('get_price', 'Get price', { type: 'confirm_quote' }, { style: 'primary' })],
  };
}

export function handleEvent(draft: OrderDraftData, event: ChatOrderEvent, ctx: EngineContext): EngineResult {
  const shop = ctx.shop;
  switch (event.type) {
    case 'start':
    case 'shop_selected':
    case 'new_order': {
      if (!shop || !draft.items.length) return result(draft, [greeting(shop)]);
      // Shop changed with files already in the draft: keep only options the new shop offers
      const notes: string[] = [];
      const items = draft.items.map((item) => {
        if (isOptionAllowed(shop.catalog, catalogOptions(item, item.options)).ok) return item;
        const fresh = item.kind === 'document' ? defaultDocumentItem(draft, { receipt: item.receipt, name: item.fileName, pages: item.pages }, shop) : null;
        notes.push(`“${item.fileName}”${fresh && !('error' in fresh) ? ' was reset to what this shop offers' : ' can’t be printed here and was removed'}`);
        return fresh && !('error' in fresh) ? { ...fresh, id: item.id } : null;
      });
      const kept = items.filter((i): i is DraftItem => Boolean(i));
      const next = unquote({ ...draft, items: kept });
      return result(next, [
        {
          text: `Now ordering from ${shop.name}.${notes.length ? ` ${notes.join('; ')}.` : ''}`,
          cards: kept.map((i) => buildItemCard(i, shop)),
          buttons: kept.length ? afterItemButtons(next, shop) : greeting(shop).buttons,
        },
      ]);
    }

    case 'file_added': {
      if (!shop) return result(draft, [greeting(null)]);
      const lock = locked(draft);
      if (lock) return result(draft, [lock]);
      if (draft.items.length >= MAX_ITEMS) return result(draft, [{ text: `An order can have up to ${MAX_ITEMS} files. Pay for this one first, then start a new order.` }]);
      if (event.file.estimated) {
        return result(draft, [{ text: `I couldn’t count the pages of “${event.file.name}”. Please save it as a PDF and send it again.` }]);
      }
      const item = defaultDocumentItem(draft, event.file, shop);
      if ('error' in item) return result(draft, [{ text: item.error }]);
      const next = unquote({ ...draft, items: [...draft.items, item], selectedItemId: item.id });
      const card = buildItemCard(item, shop);
      return result(next, [
        {
          text: `Got “${item.fileName}” (${item.pages} ${item.pages === 1 ? 'page' : 'pages'}). Tap to choose how to print it, or just tell me (e.g. “2 copies colour, double-sided”).`,
          cards: [card],
          buttons: afterItemButtons(next, shop),
        },
      ]);
    }

    case 'photo_added': {
      if (!shop) return result(draft, [greeting(null)]);
      const lock = locked(draft);
      if (lock) return result(draft, [lock]);
      if (draft.items.length >= MAX_ITEMS) return result(draft, [{ text: `An order can have up to ${MAX_ITEMS} files.` }]);
      const options: DraftItemOptions = { pageSize: 'A4', color: 'color', sided: 'single', copies: 1, perSheet: event.perSheet };
      const check = isOptionAllowed(shop.catalog, { product: event.product, pageSize: 'A4', color: 'color', sided: 'single', perSheet: event.perSheet });
      if (!check.ok) return result(draft, [{ text: `Sorry, ${lowerFirst(check.reason)}. ${capabilitySummary(shop)}` }]);
      const item: DraftItem = { id: nextItemId(draft), kind: 'photo', receipt: event.file.receipt, fileName: event.file.name, pages: event.file.pages, mime: event.file.mime, product: event.product, options };
      const next = unquote({ ...draft, items: [...draft.items, item], selectedItemId: item.id });
      return result(next, [{ text: `Added ${PHOTO_LABEL[event.product].toLowerCase()} (${event.perSheet} per sheet). How many sheets?`, cards: [buildItemCard(item, shop)], buttons: afterItemButtons(next, shop) }]);
    }

    case 'select_item': {
      if (!shop) return result(draft, [greeting(null)]);
      const item = draft.items.find((i) => i.id === event.itemId);
      if (!item) return result(draft, [], [], true);
      return result({ ...draft, selectedItemId: item.id }, []);
    }

    case 'remove_item': {
      if (!shop) return result(draft, [greeting(null)]);
      const lock = locked(draft);
      if (lock) return result(draft, [lock]);
      const item = draft.items.find((i) => i.id === event.itemId);
      if (!item) return result(draft, []);
      const items = draft.items.filter((i) => i.id !== item.id);
      const next = unquote({ ...draft, items, selectedItemId: items[items.length - 1]?.id, awaiting: null });
      return result(next, [{ text: `Removed “${item.fileName}”.`, buttons: items.length ? afterItemButtons(next, shop) : greeting(shop).buttons }]);
    }

    case 'option_set': {
      if (!shop) return result(draft, [greeting(null)]);
      const lock = locked(draft);
      if (lock) return result(draft, [lock]);
      return changeItem(draft, event.itemId, event.changes, shop, null);
    }

    case 'text_instruction': {
      if (!shop) return result(draft, [], [], false);
      // Answers to a question the assistant asked
      if (draft.awaiting?.field === 'phone' && event.phone) {
        return confirmQuote({ ...draft, customer: { ...draft.customer, phone: event.phone }, awaiting: null }, { ...ctx, shop });
      }
      const awaitingPages = draft.awaiting?.field === 'colorPages' ? draft.awaiting.itemId : undefined;
      if (awaitingPages && event.colorPages?.length) {
        return changeItem(draft, awaitingPages, { colorPages: event.colorPages }, shop, 'Colour pages set');
      }
      if (!event.changes && !event.unsupported?.length) return result(draft, [], [], false);
      const lock = locked(draft);
      if (lock) return result(draft, [lock]);
      if (!event.changes) {
        return result(draft, [{ text: `Sorry, ${shop.name} can’t do ${event.unsupported!.join(', ')}. ${capabilitySummary(shop)}` }]);
      }
      const out = changeItem(draft, event.changes.colorPages ? awaitingPages ?? undefined : undefined, event.changes, shop, 'Got it');
      if (event.unsupported?.length && out.replies[0]) {
        out.replies[0] = { ...out.replies[0], text: `${out.replies[0].text} (I can’t arrange ${event.unsupported.join(', ')} here.)` };
      }
      return out;
    }

    case 'delivery_set': {
      if (!shop) return result(draft, [greeting(null)]);
      const lock = locked(draft);
      if (lock) return result(draft, [lock]);
      const point = event.delivery.pickupPoint;
      if (point && !shop.pickupPoints.includes(point)) {
        return result(draft, [{ text: `${point} isn’t one of ${shop.name}’s pickup points.`, buttons: deliveryReply(draft, shop).buttons }]);
      }
      const changed = draft.delivery.type !== 'pickup' || draft.delivery.pickupPoint !== point;
      const next = changed ? unquote({ ...draft, delivery: { type: 'pickup', ...(point ? { pickupPoint: point } : {}) } }) : draft;
      return result(next, [deliveryReply(next, shop)]);
    }

    case 'slot_set': {
      if (!shop) return result(draft, [greeting(null)]);
      const lock = locked(draft);
      if (lock) return result(draft, [lock]);
      if (draft.delivery.type !== 'pickup') return result(draft, [{ text: 'Time slots are for pickup orders.' }]);
      const slot = (shop.slots[draft.delivery.pickupPoint ?? ''] ?? []).find((s) => s.date === event.date && s.slotId === event.slotId);
      if (!slot) return result(draft, [{ text: 'That time slot isn’t available any more. Please pick another.', buttons: slotButtons(draft, shop) }]);
      const next = unquote({ ...draft, delivery: { ...draft.delivery, slot: { date: slot.date, slotId: slot.slotId, label: `${slot.dayLabel} ${slot.label}` } } });
      return result(next, [{ text: `${deliveryLabel(next, shop)}. Ready for the price?`, buttons: [btn('get_price', 'Get price', { type: 'confirm_quote' }, { style: 'primary' })] }]);
    }

    case 'home_delivery_set': {
      if (!shop) return result(draft, [greeting(null)]);
      const lock = locked(draft);
      if (lock) return result(draft, [lock]);
      if (!event.choices.length) {
        return result(draft, [{ text: `${shop.name} can’t deliver to ${event.address.pinCode} (no courier or shop delivery reaches it). Please choose pickup.`, buttons: deliveryReply(draft, shop).buttons }]);
      }
      const next = unquote({ ...draft, delivery: { type: 'delivery', address: event.address, choices: event.choices } });
      return result(next, [{ text: `Delivering to ${event.address.city} ${event.address.pinCode}. Choose a delivery option:`, buttons: deliverySpeedButtons(next) }]);
    }

    case 'delivery_speed_set': {
      if (!shop) return result(draft, [greeting(null)]);
      const lock = locked(draft);
      if (lock) return result(draft, [lock]);
      const choice = draft.delivery.type === 'delivery' ? draft.delivery.choices?.find((c) => c.speed === event.speed) : undefined;
      if (!choice) return result(draft, [{ text: 'Please enter your delivery address first.', buttons: [btn('home', 'Home delivery', undefined, { action: { type: 'home_delivery_form' } })] }]);
      const next = unquote({ ...draft, delivery: { ...draft.delivery, speed: choice.speed, chargePaise: choice.chargePaise } });
      return result(next, [{ text: `${deliveryLabel(next, shop)}, ${rupees(choice.chargePaise)}.`, buttons: [btn('get_price', 'Get price', { type: 'confirm_quote' }, { style: 'primary' })] }]);
    }

    case 'confirm_quote': {
      if (!shop) return result(draft, [greeting(null)]);
      return confirmQuote(draft, { ...ctx, shop });
    }

    case 'edit_order': {
      if (!shop) return result(draft, [greeting(null)]);
      const lock = locked(draft);
      if (lock) return result(draft, [lock]);
      const next = unquote(draft);
      return result(next, [{ text: 'Sure. Change the options below, send another file, or tell me what to change.', cards: next.items.map((i) => buildItemCard(i, shop)), buttons: afterItemButtons(next, shop) }]);
    }

    case 'choose_payment': {
      if (!shop) return result(draft, [greeting(null)]);
      if (draft.state === 'awaiting_payment' && draft.payment) {
        const p = draft.payment;
        if (p.method === 'online' && p.paymentUrl && p.referenceId) {
          return result(draft, [{ text: 'Your payment link is ready.', buttons: [btn('open_pay', `Pay ${rupees(p.total ?? 0)}`, undefined, { action: { type: 'open_payment', url: p.paymentUrl, referenceId: p.referenceId }, style: 'primary' })] }]);
        }
        return result(draft, [{ text: p.orderId ? `Order #${p.orderId} is already placed.` : 'Your order is being placed…' }]);
      }
      const lock = locked(draft);
      if (lock) return result(draft, [lock]);
      if (draft.state !== 'quoted' || !draft.quote || draft.quote.version !== event.quoteVersion) {
        // Stale card: price it again and show the current quote
        const fresh = confirmQuote(draft, { ...ctx, shop });
        if (fresh.draft.state === 'quoted') fresh.replies.unshift({ text: 'Your order changed since that price, so here is the updated one.' });
        return fresh;
      }
      if (event.method === 'cod' && !draft.quote.cod.eligible) {
        return result(draft, [{ text: draft.quote.cod.reason ?? 'Cash on pickup isn’t available for this order.', buttons: [btn('pay_online', `Pay ${rupees(draft.quote.total)}`, { type: 'choose_payment', method: 'online', quoteVersion: draft.quote.version }, { style: 'primary' })] }]);
      }
      const attempt = (draft.payment?.attempt ?? 0) + 1;
      const next: OrderDraftData = { ...draft, state: 'awaiting_payment', payment: { method: event.method, attempt } };
      return result(next, [], [{ type: 'checkout', method: event.method, idempotencyKey: `chat_${draft.id}_${attempt}` }]);
    }

    case 'checkout_created': {
      const r = event.result;
      const method = r.isCod ? 'cod' : 'online';
      const next: OrderDraftData = {
        ...draft,
        state: 'awaiting_payment',
        orderId: r.orderId ?? draft.orderId,
        payment: { ...(draft.payment ?? { attempt: 1 }), method, referenceId: r.referenceId, paymentUrl: r.isCod ? undefined : r.paymentUrl, orderId: r.orderId, total: r.total, expiresAt: r.expiresAt },
      };
      if (r.isCod) {
        return result(next, [
          {
            text: `Order #${r.orderId} placed with Cash on Pickup. Pay ${rupees(r.total)} in cash when you collect. ${shop?.name ?? 'The shop'} will confirm it here and start printing.`,
            cards: [{ type: 'payment', status: 'cod_placed', method: 'cod', total: r.total, orderId: r.orderId }],
            buttons: r.orderId ? [btn('view_order', 'View order', undefined, { action: { type: 'open_link', url: `/orders/${encodeURIComponent(r.orderId)}` } })] : [],
          },
        ]);
      }
      return result(next, [
        {
          text: `Order #${r.orderId} is ready. Pay ${rupees(r.total)} securely with Razorpay (UPI, cards, netbanking). I’ll confirm here as soon as it’s paid.`,
          cards: [{ type: 'payment', status: 'pending', method: 'online', total: r.total, referenceId: r.referenceId, orderId: r.orderId, paymentUrl: r.paymentUrl }],
          buttons: [btn('open_pay', `Pay ${rupees(r.total)}`, undefined, { action: { type: 'open_payment', url: r.paymentUrl, referenceId: r.referenceId }, style: 'primary' })],
        },
      ]);
    }

    case 'checkout_failed': {
      const next: OrderDraftData = { ...draft, state: 'collecting', quote: undefined, payment: draft.payment ? { method: draft.payment.method, attempt: draft.payment.attempt } : undefined };
      return result(next, [{ text: `I couldn’t place the order: ${lowerFirst(event.reason)}`, buttons: shop ? afterItemButtons(next, shop) : [] }]);
    }

    case 'payment_completed': {
      if (draft.state === 'paid') return result(draft, []);
      if (draft.orderId && event.orderId !== draft.orderId) return result(draft, []);
      const total = event.total ?? draft.payment?.total ?? draft.quote?.total ?? 0;
      const next: OrderDraftData = { ...draft, state: 'paid', orderId: event.orderId, payment: { ...(draft.payment ?? { method: 'online', attempt: 1 }), paidAt: ctx.now.toISOString() } };
      return result(next, [
        {
          text: `Paid ✓ ${rupees(total)}. Order #${event.orderId} is with ${shop?.name ?? 'the shop'}; I’ll post updates here. Your invoice is on its way to your email.`,
          cards: [{ type: 'payment', status: 'paid', method: 'online', total, orderId: event.orderId, referenceId: event.referenceId }],
          buttons: [
            btn('view_order', 'View order & invoice', undefined, { action: { type: 'open_link', url: `/orders/${encodeURIComponent(event.orderId)}` } }),
            btn('new_order', 'New order', { type: 'new_order' }),
          ],
        },
      ]);
    }

    case 'payment_expired': {
      if (draft.state !== 'awaiting_payment' || draft.payment?.method !== 'online' || draft.payment.referenceId !== event.referenceId) return result(draft, []);
      const next: OrderDraftData = { ...draft, state: draft.quote ? 'quoted' : 'collecting', orderId: undefined, payment: { method: 'online', attempt: draft.payment.attempt } };
      return result(next, [
        {
          text: 'That payment link expired before it was paid. Tap Pay to get a new one.',
          cards: [{ type: 'payment', status: 'expired', method: 'online', total: draft.payment.total ?? 0, referenceId: event.referenceId }],
          buttons: next.quote ? [btn('pay_online', `Pay ${rupees(next.quote.total)}`, { type: 'choose_payment', method: 'online', quoteVersion: next.quote.version }, { style: 'primary' })] : [],
        },
      ]);
    }

    case 'order_status': {
      if (!draft.orderId || draft.orderId !== event.orderId || draft.statusPosted.includes(event.status)) return result(draft, []);
      let next: OrderDraftData = { ...draft, statusPosted: [...draft.statusPosted, event.status] };
      // Cash on Pickup is paid when collected; a cancelled or refunded order ends the draft
      if (draft.state === 'awaiting_payment' && (event.status === 'completed' || event.status === 'delivered')) next = { ...next, state: 'paid' };
      if (event.status === 'cancelled' || event.status === 'refunded') next = { ...next, state: 'cancelled' };
      const label = statusText(event.status, draft, shop);
      if (!label) return result(next, []);
      return result(next, [
        {
          text: label,
          cards: [{ type: 'order_status', orderId: event.orderId, status: event.status, label: statusInfo(event.status).label, ...(event.detail ? { detail: event.detail } : {}) }],
          buttons: event.status === 'completed' || event.status === 'delivered' ? [btn('new_order', 'New order', { type: 'new_order' })] : [],
        },
      ]);
    }

    case 'cancel': {
      if (draft.state === 'awaiting_payment' || draft.state === 'paid') {
        return result(draft, [{ text: 'This order has already been placed, so it can’t be cancelled here. Ask the shop in this chat if you need help.' }]);
      }
      if (draft.state === 'cancelled') return result(draft, []);
      return result({ ...draft, state: 'cancelled', quote: undefined, awaiting: null }, [{ text: 'Order cancelled. Nothing was charged.', buttons: [btn('new_order', 'New order', { type: 'new_order' })] }]);
    }
  }
}

function statusText(status: string, draft: OrderDraftData, shop: EngineShop | null): string | null {
  const id = draft.orderId;
  const where = draft.delivery.pickupPoint ?? shop?.name ?? 'the shop';
  const slot = draft.delivery.slot ? `, ${draft.delivery.slot.label}` : '';
  switch (status) {
    case 'processing':
      return `${shop?.name ?? 'The shop'} accepted order #${id}.`;
    case 'printing':
      return `🖨️ Printing order #${id}…`;
    case 'printed':
      return `Order #${id} is printed.`;
    case 'ready_for_pickup':
      return `✅ Order #${id} is ready for pickup at ${where}${slot}.`;
    case 'dispatched':
      return `🚚 Order #${id} is on the way.`;
    case 'delivered':
      return `📦 Order #${id} was delivered. Thank you!`;
    case 'completed':
      return `Collected ✓ Order #${id} is complete. Thank you!`;
    case 'cancelled':
      return `Order #${id} was cancelled.`;
    case 'refunded':
      return `Order #${id} was refunded.`;
    default:
      return null;
  }
}

/** A fresh draft for a conversation. */
export function newDraft(init: Pick<OrderDraftData, 'id' | 'conversationId' | 'userId' | 'userEmail' | 'customer'> & { partnerId?: string; shopId?: string }): OrderDraftData {
  return {
    ...init,
    state: 'collecting',
    items: [],
    delivery: { type: 'pickup' },
    quoteSeq: 0,
    statusPosted: [],
    awaiting: null,
    version: 0,
  };
}
