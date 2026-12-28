import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import connectDB from '@/lib/mongodb';
import Conversation from '@/models/Conversation';
import Order from '@/models/Order';
import { canAccessOrder, isAdminSession, getCustomerUser } from '@/lib/authz';
import { ChatShopUnavailableError, ensureOrderConversation, ensureShopConversation, resolveChatActor, shopConversationKey } from '@/lib/chat/service';
import { CHAT_LIMITS, checkChatLimits } from '@/lib/chat/limits';
import { draftSummaries } from '@/lib/chatOrder/service';

const createConvSchema = z.object({
  orderId: z.string().trim().min(3).max(64).optional(),
  partnerId: z.string().regex(/^[0-9a-fA-F]{24}$/).optional(),
  // Accepted from old clients but ignored: pickup points come from the customer's own orders
  pickupPointName: z.string().trim().max(200).optional(),
});

/**
 * GET /api/chat/conversations?role=customer|partner&pickupPoint=...
 */
export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const roleHint = sp.get('role');
    const actor = await resolveChatActor(req, roleHint);
    if ('error' in actor) {
      return NextResponse.json({ success: false, error: actor.error }, { status: actor.status });
    }

    await connectDB();

    if (actor.role === 'partner') {
      const pickupPoint = sp.get('pickupPoint')?.trim();
      const query: Record<string, unknown> = { partnerId: actor.partnerId };
      if (pickupPoint && pickupPoint !== '__all__') {
        query.pickupPointName = pickupPoint;
      }
      const conversations = await Conversation.find(query)
        .sort({ lastMessageAt: -1 })
        .limit(100)
        .lean<Array<Record<string, any>>>();

      const orderIds = conversations.map((c) => c.orderId).filter(Boolean) as string[];
      const orderMap = new Map<string, Record<string, any>>();
      if (orderIds.length) {
        const orders = await Order.find({ orderId: { $in: orderIds } })
          .select('orderId status paymentMethod paymentStatus amount deliveryOption.type deliveryOption.partnerDeliveryPoint')
          .lean<Array<Record<string, any>>>();
        for (const o of orders) orderMap.set(o.orderId, o);
      }

      const enriched = conversations.map((c) => {
        const o = c.orderId ? orderMap.get(c.orderId) : undefined;
        return o
          ? {
              ...c,
              orderSummary: {
                status: o.status,
                paymentMethod: o.paymentMethod || 'online',
                paymentStatus: o.paymentStatus,
                amount: o.amount,
                deliveryType: o.deliveryOption?.type,
              },
            }
          : c;
      });
      const drafts = await draftSummaries(conversations.map((c) => String(c.conversationId)));
      const withDrafts = enriched.map((c) => {
        const d = drafts.get(String(c.conversationId));
        return d ? { ...c, draftSummary: d } : c;
      });
      const unreadTotal = conversations.reduce((sum, c) => sum + (c.unreadPartner || 0), 0);
      return NextResponse.json({ success: true, role: 'partner', conversations: withDrafts, unreadTotal });
    }

    const conversations = await Conversation.find({ customerEmail: actor.email })
      .sort({ lastMessageAt: -1 })
      .limit(100)
      .lean();
    const drafts = await draftSummaries(conversations.map((c) => String(c.conversationId)));
    const unreadTotal = conversations.reduce((sum, c) => sum + (c.unreadCustomer || 0), 0);
    return NextResponse.json({
      success: true,
      role: 'customer',
      conversations: conversations.map((c) => {
        const d = drafts.get(String(c.conversationId));
        return d ? { ...c, draftSummary: d } : c;
      }),
      unreadTotal,
    });
  } catch (error) {
    console.error('Error listing conversations:', error);
    return NextResponse.json({ success: false, error: 'Failed to load conversations' }, { status: 500 });
  }
}

/**
 * POST /api/chat/conversations
 * Opens or returns the conversation for an orderId or partnerId.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const parsed = createConvSchema.safeParse(body);
    if (!parsed.success || (!parsed.data.orderId && !parsed.data.partnerId)) {
      return NextResponse.json({ success: false, error: 'Provide orderId or partnerId' }, { status: 400 });
    }

    const sp = req.nextUrl.searchParams;
    const actor = await resolveChatActor(req, sp.get('role'));
    if ('error' in actor) {
      return NextResponse.json({ success: false, error: actor.error }, { status: actor.status });
    }

    await connectDB();

    if (parsed.data.orderId) {
      const order = await Order.findOne({ orderId: parsed.data.orderId }).lean<Record<string, any> | null>();
      if (!order) {
        return NextResponse.json({ success: false, error: 'Order not found' }, { status: 404 });
      }
      const orderPartnerId = String(order.deliveryOption?.partnerId || order.partnerId || '');
      if (actor.role === 'partner') {
        if (orderPartnerId !== actor.partnerId) {
          return NextResponse.json({ success: false, error: 'Order does not belong to your shop' }, { status: 403 });
        }
      } else {
        const sessionUser = await getCustomerUser(req);
        if (!canAccessOrder(sessionUser, order) && !isAdminSession(sessionUser)) {
          return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
        }
      }
      const conversation = await ensureOrderConversation({ orderId: parsed.data.orderId });
      return NextResponse.json({ success: true, conversation });
    }

    if (actor.role !== 'customer') {
      return NextResponse.json({ success: false, error: 'Only customers can start a general shop chat' }, { status: 400 });
    }

    // Opening new chats is limited per user (each one has its own assistant budget)
    if (!(await Conversation.exists({ key: shopConversationKey(parsed.data.partnerId!, actor.email) }))) {
      const limited = await checkChatLimits([[CHAT_LIMITS.userConversations, actor.email]]);
      if (limited) return limited;
    }
    const conversation = await ensureShopConversation({
      partnerId: parsed.data.partnerId!,
      customerEmail: actor.email,
      customerName: actor.name,
    });
    return NextResponse.json({ success: true, conversation });
  } catch (error) {
    if (error instanceof ChatShopUnavailableError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 404 });
    }
    console.error('Error creating conversation:', error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Failed to open chat' },
      { status: 500 }
    );
  }
}

