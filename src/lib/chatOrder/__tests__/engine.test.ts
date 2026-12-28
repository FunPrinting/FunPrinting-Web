import { describe, expect, it } from 'vitest';
import { handleEvent, newDraft, type EngineContext, type EngineShop } from '@/lib/chatOrder/engine';
import { parseInstruction, parsePageList } from '@/lib/chatOrder/parser';
import { quotePrintOrder } from '@/lib/payments/quote';
import { withProcessingFee } from '@/lib/payments/money';
import type { ChatOrderEvent, ItemCard, OrderDraftData } from '@/lib/chatOrder/types';

const pricing = {
  printing: {
    a4: { blackAndWhite: { singleSided: 2, doubleSided: 3 }, color: { singleSided: 10, doubleSided: 15 } },
  },
  binding: { spiral: 30, perfect: 50, staple: 10 },
  lamination: { a4: 20, a3: 40 },
};

const shop: EngineShop = {
  partnerId: '64b7f0c2a1e4d5f6a7b8c9aa',
  shopId: '64b7f0c2a1e4d5f6a7b8c9bb',
  name: 'Campus Prints',
  catalog: {
    servicesOffered: {
      printing: { enabled: true, maxPaperSize: 'a4', supportsColor: true, supportsBlackAndWhite: true, supportsDoubleSided: true },
      binding: { enabled: true, types: { spiral: true, perfect: false, staple: true } },
      lamination: { enabled: true, maxSize: 'a4' },
      plasticFiles: { enabled: false },
      photo: { passport: true, idCard: false, miniPrints: false },
    },
    pricing,
  },
  pricing,
  pickupPoints: ['Let Me Bake'],
  slots: { '': [{ date: '2026-03-02', slotId: 'store-morning', label: '10:00 AM - 12:00 PM', dayLabel: 'Mon' }], 'Let Me Bake': [] },
  cod: { enabled: true, allowAtPickupPoints: false, maxOrderAmount: 200, cashFee: 5 },
  offersDelivery: false,
};

const ctx: EngineContext = { shop, customer: { codBlocked: false, failedCodCount: 0 }, now: new Date('2026-03-01T10:00:00Z') };

function draft(over: Partial<OrderDraftData> = {}): OrderDraftData {
  return { ...newDraft({ id: '65aa00000000000000000001', conversationId: 'chat_1', userId: 'u1', userEmail: 'a@example.com', customer: { name: 'Asha', phone: '9876543210' }, partnerId: shop.partnerId, shopId: shop.shopId }), ...over };
}

const file = (pages = 10, name = 'notes.pdf') => ({ receipt: `rcpt_${name}`, name, pages, estimated: false, mime: 'application/pdf' });

function run(d: OrderDraftData, ...events: ChatOrderEvent[]) {
  let cur = d;
  let last = handleEvent(cur, events[0], ctx);
  cur = last.draft;
  for (const e of events.slice(1)) {
    last = handleEvent(cur, e, ctx);
    cur = last.draft;
  }
  return last;
}

describe('engine: files and options', () => {
  it('file_added adds an item with shop defaults and an options card of only what the shop offers', () => {
    const r = handleEvent(draft(), { type: 'file_added', file: file() }, ctx);
    expect(r.draft.items).toHaveLength(1);
    expect(r.draft.items[0]).toMatchObject({ id: 'f1', product: 'print_a4', options: { pageSize: 'A4', color: 'bw', sided: 'single', copies: 1 } });
    const card = r.replies[0].cards?.[0] as ItemCard;
    expect(card.type).toBe('item');
    const groups = Object.fromEntries(card.groups.map((g) => [g.key, g.chips.map((c) => c.label)]));
    expect(groups.color).toEqual(['B&W', 'Colour', 'Mixed colour']);
    expect(groups.sided).toEqual(['1-sided', '2-sided']);
    expect(groups.pageSize).toEqual(['A4', 'Legal']); // no A3 at an A4 shop
    expect(groups.binding).toEqual(['None', 'Spiral', 'Staple']); // perfect binding is off
    expect(groups.extras).toEqual(['Lamination']); // plastic files off
    expect(r.replies[0].buttons?.map((b) => b.id)).toContain('get_price');
  });

  it('refuses files whose pages could not be counted', () => {
    const r = handleEvent(draft(), { type: 'file_added', file: { ...file(), estimated: true } }, ctx);
    expect(r.draft.items).toHaveLength(0);
    expect(r.replies[0].text).toMatch(/couldn’t count the pages/);
  });

  it('option_set is validated against the shop', () => {
    const base = handleEvent(draft(), { type: 'file_added', file: file() }, ctx).draft;
    const ok = handleEvent(base, { type: 'option_set', changes: { color: 'color', sided: 'double', copies: 2, binding: 'spiral' } }, ctx);
    expect(ok.draft.items[0].options).toMatchObject({ color: 'color', sided: 'double', copies: 2, bindingType: 'spiral' });
    const plus = handleEvent(ok.draft, { type: 'option_set', itemId: 'f1', changes: { copiesDelta: 1 } }, ctx);
    expect(plus.draft.items[0].options.copies).toBe(3);

    for (const changes of [{ pageSize: 'A3' as const }, { binding: 'perfect' as const }, { plasticFile: true }, { copies: 101 }]) {
      const refused = handleEvent(ok.draft, { type: 'option_set', changes }, ctx);
      expect(refused.draft).toBe(ok.draft); // unchanged
      expect(refused.replies[0].text).toMatch(/^Sorry, /);
      expect(refused.replies[0].text).toContain('Campus Prints can do:');
    }
  });

  it('mixed colour asks for the colour pages and accepts them from text', () => {
    const base = handleEvent(draft(), { type: 'file_added', file: file(8) }, ctx).draft;
    const mixed = handleEvent(base, { type: 'option_set', changes: { color: 'mixed' } }, ctx);
    expect(mixed.draft.awaiting).toEqual({ field: 'colorPages', itemId: 'f1' });
    const pages = handleEvent(mixed.draft, { type: 'text_instruction', text: '1-3, 7', changes: null, source: 'rules', colorPages: [1, 2, 3, 7] }, ctx);
    expect(pages.draft.items[0].options).toMatchObject({ color: 'mixed', colorPages: [1, 2, 3, 7] });
    expect(pages.draft.awaiting).toBeNull();
  });

  it('a text instruction becomes option changes for the selected item and is echoed back', () => {
    const base = handleEvent(draft(), { type: 'file_added', file: file() }, ctx).draft;
    const parsed = parseInstruction('2 copies colour spiral');
    const r = handleEvent(base, { type: 'text_instruction', text: '2 copies colour spiral', changes: parsed.changes, source: 'rules', unsupported: parsed.unsupported }, ctx);
    expect(r.draft.items[0].options).toMatchObject({ copies: 2, color: 'color', bindingType: 'spiral' });
    expect(r.replies[0].text).toMatch(/^Got it: Colour · Single-sided · A4 · 2 copies · Spiral binding\. Looks right\?/);
    expect(r.replies[0].cards?.[0].type).toBe('item');
  });

  it('unparseable small talk is not handled by the order engine', () => {
    const base = handleEvent(draft(), { type: 'file_added', file: file() }, ctx).draft;
    const r = handleEvent(base, { type: 'text_instruction', text: 'what time do you close?', changes: null, source: 'none' }, ctx);
    expect(r.handled).toBe(false);
    expect(r.replies).toHaveLength(0);
  });

  it('unsupported requests get a polite reply with what the shop can do', () => {
    const base = handleEvent(draft(), { type: 'file_added', file: file() }, ctx).draft;
    const r = handleEvent(base, { type: 'text_instruction', text: 'glossy paper', changes: null, source: 'rules', unsupported: ['special paper'] }, ctx);
    expect(r.replies[0].text).toMatch(/can’t do special paper\. Campus Prints can do: B&W and Colour/);
  });
});

describe('engine: quote and payment', () => {
  const withFile = () => run(draft(), { type: 'file_added', file: file(10) }, { type: 'option_set', changes: { copies: 2, binding: 'spiral' } }).draft;

  it('confirm_quote prices with quote.ts and offers COD only when eligible', () => {
    const d = withFile();
    const r = handleEvent(d, { type: 'confirm_quote' }, ctx);
    const expected = quotePrintOrder({
      files: [{ name: 'notes.pdf', pages: 10, pageSize: 'A4', color: 'bw', sided: 'single', copies: 2, service: 'binding', bindingType: 'spiral', product: 'print_a4' }],
      partnerPricing: pricing,
    });
    const totals = withProcessingFee(expected.subtotal);
    expect(r.draft.state).toBe('quoted');
    expect(r.draft.quote).toMatchObject({ version: 1, subtotal: totals.subtotal, fee: totals.fee, total: totals.total });
    // 10 pages × ₹2 × 2 + spiral ₹30 × 2 = ₹100 → COD (cap ₹200) with ₹5 cash fee
    expect(totals.subtotal).toBe(10000);
    expect(r.draft.quote?.cod).toEqual({ eligible: true, cashFee: 500, total: 10500 });
    const buttons = r.replies[0].buttons!;
    expect(buttons.map((b) => b.label)).toEqual(['Pay ₹103', 'Cash on pickup ₹105', 'Change something']);
    expect(buttons[0].event).toEqual({ type: 'choose_payment', method: 'online', quoteVersion: 1 });
  });

  it('no Cash on Pickup for blocked customers or pickup points the shop excludes', () => {
    const d = withFile();
    const blocked = handleEvent(d, { type: 'confirm_quote' }, { ...ctx, customer: { codBlocked: true, failedCodCount: 1 } });
    expect(blocked.draft.quote?.cod.eligible).toBe(false);
    expect(blocked.replies[0].buttons?.map((b) => b.id)).toEqual(['pay_online', 'edit']);
    const atPoint = run(d, { type: 'delivery_set', delivery: { type: 'pickup', pickupPoint: 'Let Me Bake' } }, { type: 'confirm_quote' });
    expect(atPoint.draft.quote?.cod).toMatchObject({ eligible: false, reason: expect.stringMatching(/main store counter only/) });
  });

  it('asks for a phone number before quoting when the profile has none', () => {
    const d = { ...withFile(), customer: { name: 'Asha' } };
    const ask = handleEvent(d, { type: 'confirm_quote' }, ctx);
    expect(ask.draft.awaiting).toEqual({ field: 'phone' });
    const r = handleEvent(ask.draft, { type: 'text_instruction', text: 'it is 98765 43210', changes: null, source: 'rules', phone: '9876543210' }, ctx);
    expect(r.draft.customer.phone).toBe('9876543210');
    expect(r.draft.state).toBe('quoted');
  });

  it('changing an option after the quote drops it; a stale Pay button re-quotes instead of paying', () => {
    const quoted = handleEvent(withFile(), { type: 'confirm_quote' }, ctx).draft;
    const changed = handleEvent(quoted, { type: 'option_set', changes: { copies: 5 } }, ctx).draft;
    expect(changed.state).toBe('collecting');
    expect(changed.quote).toBeUndefined();
    const stale = handleEvent(changed, { type: 'choose_payment', method: 'online', quoteVersion: 1 }, ctx);
    expect(stale.effects).toHaveLength(0);
    expect(stale.draft.state).toBe('quoted');
    expect(stale.draft.quote?.version).toBe(2);
    expect(stale.replies[0].text).toMatch(/updated one/);
  });

  it('choose_payment asks the service to run checkout with a per-draft idempotency key', () => {
    const quoted = handleEvent(withFile(), { type: 'confirm_quote' }, ctx).draft;
    const r = handleEvent(quoted, { type: 'choose_payment', method: 'online', quoteVersion: 1 }, ctx);
    expect(r.draft.state).toBe('awaiting_payment');
    expect(r.effects).toEqual([{ type: 'checkout', method: 'online', idempotencyKey: 'chat_65aa00000000000000000001_1' }]);
    // Options are locked while payment is open
    const locked = handleEvent(r.draft, { type: 'option_set', changes: { copies: 1 } }, ctx);
    expect(locked.draft).toBe(r.draft);
    expect(locked.replies[0].text).toMatch(/waiting for payment/);
  });

  it('checkout_created shows the Pay button; payment_completed posts Paid ✓ once', () => {
    const quoted = handleEvent(withFile(), { type: 'confirm_quote' }, ctx).draft;
    const paying = run(
      quoted,
      { type: 'choose_payment', method: 'online', quoteVersion: 1 },
      { type: 'checkout_created', result: { referenceId: 'ORD1_1', paymentUrl: 'https://rzp.io/i/x', orderId: 'ORD1', total: 10300 } }
    );
    expect(paying.draft).toMatchObject({ state: 'awaiting_payment', orderId: 'ORD1', payment: { referenceId: 'ORD1_1', method: 'online' } });
    expect(paying.replies[0].buttons?.[0]).toMatchObject({ label: 'Pay ₹103', action: { type: 'open_payment', url: 'https://rzp.io/i/x', referenceId: 'ORD1_1' } });
    const paid = handleEvent(paying.draft, { type: 'payment_completed', orderId: 'ORD1', referenceId: 'ORD1_1', total: 10300 }, ctx);
    expect(paid.draft.state).toBe('paid');
    expect(paid.replies[0].text).toMatch(/^Paid ✓ ₹103\. Order #ORD1/);
    expect(paid.replies[0].cards?.[0]).toMatchObject({ type: 'payment', status: 'paid' });
    expect(handleEvent(paid.draft, { type: 'payment_completed', orderId: 'ORD1' }, ctx).replies).toHaveLength(0);
    // Another order's payment never marks this draft paid
    expect(handleEvent(paying.draft, { type: 'payment_completed', orderId: 'ORD2' }, ctx).draft.state).toBe('awaiting_payment');
  });

  it('Cash on Pickup creates the order through checkout and is refused when not eligible', () => {
    const quoted = handleEvent(withFile(), { type: 'confirm_quote' }, { ...ctx, customer: { codBlocked: true, failedCodCount: 0 } }).draft;
    const refused = handleEvent(quoted, { type: 'choose_payment', method: 'cod', quoteVersion: 1 }, ctx);
    expect(refused.effects).toHaveLength(0);
    const ok = handleEvent(handleEvent(withFile(), { type: 'confirm_quote' }, ctx).draft, { type: 'choose_payment', method: 'cod', quoteVersion: 1 }, ctx);
    expect(ok.effects[0]).toMatchObject({ type: 'checkout', method: 'cod' });
    const placed = handleEvent(ok.draft, { type: 'checkout_created', result: { referenceId: 'ORD9', paymentUrl: '/orders/ORD9', orderId: 'ORD9', isCod: true, total: 10500 } }, ctx);
    expect(placed.replies[0].cards?.[0]).toMatchObject({ type: 'payment', status: 'cod_placed', total: 10500 });
    expect(placed.draft.state).toBe('awaiting_payment');
    // Cash is paid at pickup: collecting the order completes the draft
    const collected = handleEvent(placed.draft, { type: 'order_status', orderId: 'ORD9', status: 'completed' }, ctx);
    expect(collected.draft.state).toBe('paid');
    expect(handleEvent(placed.draft, { type: 'order_status', orderId: 'ORD9', status: 'cancelled' }, ctx).draft.state).toBe('cancelled');
  });

  it('order status updates are posted once each, for this draft’s order only', () => {
    const paid = run(
      handleEvent(withFile(), { type: 'confirm_quote' }, ctx).draft,
      { type: 'slot_set', date: '2026-03-02', slotId: 'store-morning' },
      { type: 'confirm_quote' },
      { type: 'choose_payment', method: 'online', quoteVersion: 2 },
      { type: 'checkout_created', result: { referenceId: 'ORD1_1', paymentUrl: 'u', orderId: 'ORD1', total: 10300 } },
      { type: 'payment_completed', orderId: 'ORD1' }
    ).draft;
    const ready = handleEvent(paid, { type: 'order_status', orderId: 'ORD1', status: 'ready_for_pickup' }, ctx);
    expect(ready.replies[0].text).toBe('✅ Order #ORD1 is ready for pickup at Campus Prints, Mon 10:00 AM - 12:00 PM.');
    expect(handleEvent(ready.draft, { type: 'order_status', orderId: 'ORD1', status: 'ready_for_pickup' }, ctx).replies).toHaveLength(0);
    expect(handleEvent(ready.draft, { type: 'order_status', orderId: 'ORD2', status: 'printing' }, ctx).replies).toHaveLength(0);
    expect(handleEvent(ready.draft, { type: 'order_status', orderId: 'ORD1', status: 'completed' }, ctx).replies[0].text).toMatch(/^Collected ✓/);
  });

  it('without a shop the first message asks to choose one', () => {
    const r = handleEvent(draft({ partnerId: undefined }), { type: 'start' }, { ...ctx, shop: null });
    expect(r.replies[0].buttons?.[0]).toMatchObject({ action: { type: 'choose_shop' } });
    const withShop = handleEvent(draft(), { type: 'start' }, ctx);
    expect(withShop.replies[0].buttons?.map((b) => b.label)).toEqual(['📎 Send a document', 'Passport photos', 'Change shop']);
  });
});

describe('rule-based parser', () => {
  const cases: Array<[string, Record<string, unknown> | null]> = [
    ['2 copies colour spiral', { copies: 2, color: 'color', binding: 'spiral' }],
    ['print in black and white, double sided, x3', { color: 'bw', sided: 'double', copies: 3 }],
    ['B/W single side A4', { color: 'bw', sided: 'single', pageSize: 'A4' }],
    ['three copies on A3 please', { copies: 3, pageSize: 'A3' }],
    ['legal size, staple it', { pageSize: 'Legal', binding: 'staple' }],
    ['perfect binding and laminate', { binding: 'perfect', lamination: true }],
    ['no binding', { binding: 'none' }],
    ['bind it', { binding: 'any' }],
    ['pages 1-3 in colour', { color: 'mixed', colorPages: [1, 2, 3] }],
    ['colour pages: 2, 4-5', { color: 'mixed', colorPages: [2, 4, 5] }],
    ['back to back with a plastic file', { sided: 'double', plasticFile: true }],
    ['thanks!', null],
  ];
  it.each(cases)('%s', (text, expected) => {
    expect(parseInstruction(text).changes).toEqual(expected);
  });

  it('flags unsupported requests and finds phone numbers', () => {
    expect(parseInstruction('glossy paper, hardcover').unsupported).toEqual(['special paper', 'hardcover binding']);
    expect(parseInstruction('my number is +91 98765-43210').phone).toBe('9876543210');
  });

  it('reads page lists', () => {
    expect(parsePageList('1-3, 7')).toEqual([1, 2, 3, 7]);
    expect(parsePageList('pages 2 to 4 and 9')).toEqual([2, 3, 4, 9]);
    expect(parsePageList('hello')).toBeNull();
    expect(parsePageList('0, 3')).toBeNull();
  });
});
