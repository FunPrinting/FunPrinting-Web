import { NextRequest, NextResponse } from 'next/server';
import connectDB from '@/lib/mongodb';
import { requireUser } from '@/lib/authz';
import { withRequestLogger } from '@/lib/logger';
import Conversation, { type IConversation } from '@/models/Conversation';
import OrderDraft from '@/models/OrderDraft';
import Shop from '@/models/Shop';
import { normaliseShopCode } from '@/lib/shops/code';
import { ChatShopUnavailableError, ensureShopConversation, shopConversationKey } from '@/lib/chat/service';
import { CHAT_LIMITS, checkChatLimits } from '@/lib/chat/limits';
import { badRequest, openChatSchema } from '@/lib/chatOrder/http';
import { handleEvent, newDraft } from '@/lib/chatOrder/engine';
import { dispatch, getOrCreateDraft, latestDraft } from '@/lib/chatOrder/service';

export const runtime = 'nodejs';

/**
 * POST /api/chat/order — open the order chat with a shop.
 *
 * Body: { shopCode } (from /chat?shop=<code>) or { partnerId, shopId? } (ShopPicker),
 * optional fromConversationId to carry files over when switching shops.
 * → { success, conversationId } (created or existing; the assistant greets new chats)
 * Without a shop: { success, conversationId: null, greeting } — the assistant's first
 * message, asking the customer to choose a shop.
 */
export async function POST(request: NextRequest) {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  const log = withRequestLogger(request, { userId: user.id });
  const parsed = openChatSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return badRequest(parsed.error);
  let { partnerId, shopId } = parsed.data;
  try {
    await connectDB();
    if (parsed.data.shopCode) {
      const code = normaliseShopCode(parsed.data.shopCode);
      const shop = code ? await Shop.findOne({ code, isActive: true }).select('partnerId').lean<{ _id: unknown; partnerId: string } | null>() : null;
      if (!shop) return NextResponse.json({ success: false, error: 'We could not find this shop. Check the code, or choose a shop near you.' }, { status: 404 });
      partnerId = shop.partnerId;
      shopId = String(shop._id);
    }
    if (!partnerId) {
      const draft = newDraft({ id: 'none', conversationId: '', userId: user.id, userEmail: user.email, customer: { name: user.name || 'Customer' } });
      const { replies } = handleEvent(draft, { type: 'start' }, { shop: null, customer: { codBlocked: false, failedCodCount: 0 }, now: new Date() });
      return NextResponse.json({ success: true, conversationId: null, greeting: replies[0] });
    }
    if (shopId && !(await Shop.exists({ _id: shopId, partnerId, isActive: true }))) {
      return NextResponse.json({ success: false, error: 'This shop is not available right now.' }, { status: 404 });
    }
    const email = user.email.toLowerCase();
    if (!(await Conversation.exists({ key: shopConversationKey(partnerId, email) }))) {
      const limited = await checkChatLimits([[CHAT_LIMITS.userConversations, email]]);
      if (limited) return limited;
    }
    const conv = await ensureShopConversation({ partnerId, customerEmail: email, customerName: user.name || email.split('@')[0] });
    const existing = await latestDraft(conv.conversationId);
    const draft = existing ?? (await getOrCreateDraft(conv, user));
    const isNew = !existing;

    // Files carried over from the customer's draft in another chat (switching shops)
    let carried = false;
    if (parsed.data.fromConversationId && parsed.data.fromConversationId !== conv.conversationId && ['collecting', 'quoted'].includes(draft.state) && !draft.items.length) {
      const from = await Conversation.findOne({ conversationId: parsed.data.fromConversationId, customerEmail: email }).lean<IConversation | null>();
      const source = from ? await latestDraft(from.conversationId) : null;
      if (source && ['collecting', 'quoted'].includes(source.state) && source.items.length) {
        await OrderDraft.updateOne({ _id: draft.id, version: draft.version }, { $set: { items: source.items, selectedItemId: source.selectedItemId, shopId }, $inc: { version: 1 } });
        carried = true;
      }
    }
    if (carried || (shopId && shopId !== draft.shopId && ['collecting', 'quoted'].includes(draft.state))) {
      if (!carried) await OrderDraft.updateOne({ _id: draft.id }, { $set: { shopId }, $inc: { version: 1 } });
      await dispatch({ conv, user, event: { type: 'shop_selected' }, requestOrigin: request.nextUrl.origin });
    } else if (existing && (existing.state === 'paid' || existing.state === 'cancelled')) {
      // Coming back after a finished order (or from a shop's QR code): start the next one
      await dispatch({ conv, user, event: { type: 'new_order' }, fresh: true, requestOrigin: request.nextUrl.origin });
      if (shopId && shopId !== existing.shopId) {
        const next = await latestDraft(conv.conversationId);
        if (next) await OrderDraft.updateOne({ _id: next.id }, { $set: { shopId }, $inc: { version: 1 } });
      }
    } else if (isNew) {
      if (shopId && shopId !== draft.shopId) await OrderDraft.updateOne({ _id: draft.id }, { $set: { shopId }, $inc: { version: 1 } });
      await dispatch({ conv, user, event: { type: 'start' }, requestOrigin: request.nextUrl.origin });
    }
    return NextResponse.json({ success: true, conversationId: conv.conversationId });
  } catch (error) {
    if (error instanceof ChatShopUnavailableError) return NextResponse.json({ success: false, error: error.message }, { status: 404 });
    log.error({ err: error }, 'opening order chat failed');
    return NextResponse.json({ success: false, error: 'Could not open the chat. Please try again.' }, { status: 500 });
  }
}
