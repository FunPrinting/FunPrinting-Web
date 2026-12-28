import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import connectDB from '@/lib/mongodb';
import ChatMessage from '@/models/ChatMessage';
import Conversation from '@/models/Conversation';
import Order from '@/models/Order';
import Partner from '@/models/Partner';
import { appendChatMessage, resolveChatActor } from '@/lib/chat/service';
import { maybeHandleAiAutoReply } from '@/lib/chat/aiResponder';
import { draftView, latestDraft, syncDraftPayment } from '@/lib/chatOrder/service';
import { CHAT_LIMITS, checkChatLimits } from '@/lib/chat/limits';
import { clampPage, cursorFilter, INITIAL_PAGE, MAX_PAGE, parseCursor } from '@/lib/chat/cursor';

const sendSchema = z.object({
  body: z.string().trim().min(1, 'Message cannot be empty').max(2000, 'Message is too long'),
});

async function authorizeConversation(conversationId: string, req: NextRequest) {
  const actor = await resolveChatActor(req, req.nextUrl.searchParams.get('role'));
  if ('error' in actor) return { error: actor.error, status: actor.status };

  await connectDB();
  const conv = await Conversation.findOne({ conversationId }).lean();
  if (!conv) return { error: 'Conversation not found', status: 404 };

  if (actor.role === 'partner') {
    if (conv.partnerId !== actor.partnerId) return { error: 'Forbidden', status: 403 };
  } else {
    if (conv.customerEmail !== actor.email) return { error: 'Forbidden', status: 403 };
  }

  return { actor, conv };
}

/**
 * GET /api/chat/conversations/[id]/messages?role=...&peek=1
 *   (no cursor)            → newest INITIAL_PAGE messages, ascending, with hasOlder
 *   &before=<iso>&beforeId → the page before that message ("load older")
 *   &after=<iso>&afterId   → messages newer than that one, ascending (polling)
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const auth = await authorizeConversation(id, req);
    if ('error' in auth) {
      return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
    }

    const sp = req.nextUrl.searchParams;
    const peek = sp.get('peek') === '1';
    const after = parseCursor(sp.get('after'), sp.get('afterId'));
    const before = parseCursor(sp.get('before'), sp.get('beforeId'));
    const limit = clampPage(sp.get('limit'), after ? MAX_PAGE : INITIAL_PAGE);
    // after: newer messages, oldest first (polling). Otherwise the newest `limit` messages
    // (before a cursor when loading older ones), returned in ascending display order.
    let messagesQuery;
    if (after) {
      messagesQuery = ChatMessage.find({ conversationId: id, ...cursorFilter(after, 'after') }).sort({ createdAt: 1, _id: 1 }).limit(limit).lean();
    } else {
      messagesQuery = ChatMessage.find({ conversationId: id, ...(before ? cursorFilter(before, 'before') : {}) })
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .lean();
    }
    const [rows, order] = await Promise.all([
      messagesQuery,
      auth.conv.orderId
        ? Order.findOne({ orderId: auth.conv.orderId })
            .select('orderId status paymentStatus amount deliveryNumber expectedDate deliveryOption originalFileName originalFileNames')
            .lean()
        : null,
    ]);
    let messages = rows;
    let hasOlder = false;
    if (!after) {
      hasOlder = rows.length > limit;
      messages = rows.slice(0, limit).reverse();
    }
    // Chat orders (/chat): the current draft, sent again only when it changed
    let draft: unknown;
    let current = await latestDraft(id);
    if (current && auth.actor.role === 'customer') {
      const synced = await syncDraftPayment(auth.conv, current).catch(() => null);
      if (synced) current = synced.draft;
    }
    if (current && String(current.version) !== sp.get('draftVersion')) {
      draft = await draftView(current, auth.actor.role);
    }

    if (!peek) {
      const clearField = auth.actor.role === 'partner' ? { unreadPartner: 0 } : { unreadCustomer: 0 };
      await Conversation.updateOne({ conversationId: id }, { $set: clearField });
    }

    return NextResponse.json({
      success: true,
      conversation: auth.conv,
      order,
      messages,
      hasOlder,
      ...(draft ? { draft } : {}),
      hasDraft: Boolean(current),
    });
  } catch (error) {
    console.error('Error fetching messages:', error);
    return NextResponse.json({ success: false, error: 'Failed to load messages' }, { status: 500 });
  }
}

/**
 * POST /api/chat/conversations/[id]/messages?role=...
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const auth = await authorizeConversation(id, req);
    if ('error' in auth) {
      return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
    }

    const raw = await req.json().catch(() => null);
    const parsed = sendSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: parsed.error.issues[0]?.message || 'Invalid message' }, { status: 400 });
    }

    // Per sender and per conversation, before anything is stored or any assistant runs
    const limited = await checkChatLimits([
      [CHAT_LIMITS.userMessages, auth.actor.role === 'partner' ? `partner:${auth.actor.partnerId}` : auth.actor.email],
      [CHAT_LIMITS.conversationMessages, id],
    ]);
    if (limited) return limited;
    const senderType = auth.actor.role === 'partner' ? 'partner' : 'customer';
    const senderId = auth.actor.role === 'partner' ? auth.actor.partnerId : auth.actor.userId;
    const senderName = auth.actor.role === 'partner' ? auth.actor.partnerName : auth.actor.name;

    let aiPauseMinutes: number | undefined;
    if (auth.actor.role === 'partner') {
      const partnerCfg = await Partner.findById(auth.actor.partnerId)
        .select('aiAssistant.autoPauseMinutes')
        .lean<{ aiAssistant?: { autoPauseMinutes?: number } } | null>();
      aiPauseMinutes = partnerCfg?.aiAssistant?.autoPauseMinutes;
    }

    const result = await appendChatMessage({
      conversationId: id,
      senderType,
      senderId,
      senderName,
      body: parsed.data.body,
      aiPauseMinutes,
    });

    const aiReply =
      senderType === 'customer'
        ? await maybeHandleAiAutoReply({ conversationId: id, messageBody: parsed.data.body }).catch(() => null)
        : null;

    return NextResponse.json({
      success: true,
      message: result.message,
      aiMessage: aiReply?.aiMessage ?? null,
      conversation: aiReply?.conversation ?? result.conversation,
    });
  } catch (error) {
    console.error('Error sending message:', error);
    return NextResponse.json({ success: false, error: 'Failed to send message' }, { status: 500 });
  }
}

