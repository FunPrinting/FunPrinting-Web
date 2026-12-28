import { NextRequest, NextResponse } from 'next/server';
import { withRequestLogger } from '@/lib/logger';
import OrderDraft from '@/models/OrderDraft';
import Shop from '@/models/Shop';
import { verifyUploadReceipt } from '@/lib/uploads/receipt';
import { appendChatMessage } from '@/lib/chat/service';
import { maybeHandleAiAutoReply } from '@/lib/chat/aiResponder';
import { CHAT_LIMITS, checkChatLimits } from '@/lib/chat/limits';
import { authorizeCustomerConversation, badRequest, chatOrderRequestSchema, type ChatOrderRequest } from '@/lib/chatOrder/http';
import { deliveryChoicesFor, dispatch, draftView, getOrCreateDraft, parseTextEvent, type DispatchInput } from '@/lib/chatOrder/service';
import type { IChatMessage } from '@/models/ChatMessage';
import type { ChatOrderEvent } from '@/lib/chatOrder/types';

export const runtime = 'nodejs';
export const maxDuration = 30;

const EVENT_LABEL: Partial<Record<ChatOrderEvent['type'], string>> = {
  confirm_quote: 'Get price',
  edit_order: 'Change something',
  cancel: 'Cancel order',
  new_order: 'New order',
};

const PHOTO_LABEL = { passport_photo: 'Passport photos', id_card_copy: 'ID card copy', mini_prints: 'Mini prints' } as const;

/**
 * POST /api/chat/order/[conversationId]/events — one customer action in the order chat.
 *
 * Body (chatOrderRequestSchema):
 *   { kind: 'event', event, label? }   a tapped button / chip (client events only)
 *   { kind: 'text', text }             free text: parsed into option changes, else the support assistant answers
 *   { kind: 'file', receipt }          an uploaded document (UploadReceipt)
 *   { kind: 'photo', receipt, product, perSheet, preview? }   a PhotoSheetBuilder result
 *   { kind: 'home_delivery', address } priced with the shop's delivery options
 *   { kind: 'shop', shopId? }          another shop of the same partner
 * → { success, draft, messages } (messages created by this request, ascending)
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ conversationId: string }> }) {
  const { conversationId } = await params;
  const auth = await authorizeCustomerConversation(conversationId);
  if (auth instanceof NextResponse) return auth;
  const { user, conv } = auth;
  const log = withRequestLogger(request, { userId: user.id, conversationId });
  const parsed = chatOrderRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(parsed.error);
  const limited = await checkChatLimits([
    [CHAT_LIMITS.userMessages, user.email.toLowerCase()],
    [CHAT_LIMITS.conversationMessages, conversationId],
  ]);
  if (limited) return limited;

  try {
    const body: ChatOrderRequest = parsed.data;
    const draft = await getOrCreateDraft(conv, user);
    const base = { conv, user, requestOrigin: request.nextUrl.origin };
    const messages: IChatMessage[] = [];
    let input: DispatchInput | null = null;

    switch (body.kind) {
      case 'event': {
        const label = body.label || EVENT_LABEL[body.event.type];
        input = { ...base, event: body.event, fresh: body.event.type === 'new_order', ...(label ? { echo: { body: label, metadata: { kind: 'order_action', event: body.event.type } } } : {}) };
        break;
      }
      case 'file':
      case 'photo': {
        const check = verifyUploadReceipt(body.receipt, user.email);
        if (!check.ok) return badRequest(check.error);
        const r = check.receipt;
        const file = { receipt: body.receipt, name: r.name, pages: r.pages, estimated: r.estimated, mime: r.mime };
        if (body.kind === 'file') {
          input = {
            ...base,
            event: { type: 'file_added', file },
            echo: { body: `📎 ${r.name}`, metadata: { kind: 'order_file', fileName: r.name, pages: r.pages, mime: r.mime, estimated: r.estimated } },
          };
        } else {
          input = {
            ...base,
            event: { type: 'photo_added', file, product: body.product, perSheet: body.perSheet },
            echo: { body: `🖼️ ${PHOTO_LABEL[body.product]} (${body.perSheet} per sheet)`, metadata: { kind: 'order_photo', fileName: r.name, product: body.product, perSheet: body.perSheet, ...(body.preview ? { preview: body.preview } : {}) } },
          };
        }
        break;
      }
      case 'home_delivery': {
        const choices = await deliveryChoicesFor(draft, body.address);
        input = { ...base, event: { type: 'home_delivery_set', address: body.address, choices }, echo: { body: `🏠 Deliver to ${body.address.city} ${body.address.pinCode}`, metadata: { kind: 'order_action', event: 'home_delivery_set' } } };
        break;
      }
      case 'shop': {
        if (!['collecting', 'quoted'].includes(draft.state)) {
          input = { ...base, event: { type: 'start' } };
          break;
        }
        if (body.shopId && !(await Shop.exists({ _id: body.shopId, partnerId: conv.partnerId, isActive: true }))) {
          return NextResponse.json({ success: false, error: 'This shop is not available right now.' }, { status: 404 });
        }
        await OrderDraft.updateOne({ _id: draft.id }, body.shopId ? { $set: { shopId: body.shopId }, $inc: { version: 1 } } : { $unset: { shopId: '' }, $inc: { version: 1 } });
        input = { ...base, event: { type: 'shop_selected' } };
        break;
      }
      case 'text': {
        // Staff are handling this chat: store the message, no assistant reply
        if (conv.aiPausedUntil && new Date(conv.aiPausedUntil) > new Date()) {
          const saved = await appendChatMessage({ conversationId, senderType: 'customer', senderId: user.id || user.email, senderName: user.name || conv.customerName, body: body.text });
          return NextResponse.json({ success: true, draft: await draftView(draft, 'customer'), messages: [saved.message], paused: true });
        }
        const event = await parseTextEvent(conv, draft, body.text);
        const out = await dispatch({ ...base, event, echo: { body: body.text, metadata: { kind: 'order_text', ...(event.source !== 'none' ? { parsedBy: event.source } : {}) } } });
        messages.push(...out.messages);
        if (!out.handled) {
          // Not about the order: the support assistant (grounded, budgeted) answers
          const ai = await maybeHandleAiAutoReply({ conversationId, messageBody: body.text }).catch(() => null);
          if (ai) messages.push(ai.aiMessage);
        }
        return NextResponse.json({ success: true, draft: await draftView(out.draft, 'customer'), messages });
      }
    }

    const out = await dispatch(input!);
    messages.push(...out.messages);
    return NextResponse.json({ success: true, draft: await draftView(out.draft, 'customer'), messages });
  } catch (error) {
    log.error({ err: error }, 'chat order event failed');
    return NextResponse.json({ success: false, error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}
