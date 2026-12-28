import { NextRequest, NextResponse, after } from 'next/server';
import connectDB from '@/lib/mongodb';
import { requireUser } from '@/lib/authz';
import { appendChatMessage, ensureOrderConversation } from '@/lib/chat/service';
import { postChatOrderStatusSafe } from '@/lib/chatOrder/service';
import { syncJobFromOrderStatus } from '@/lib/jobs/service';
import { isOrderOwner } from '@/lib/orderOwner';
import Order from '@/models/Order';

/**
 * POST /api/orders/[id]/collect-qr
 * Pickup handover confirmation by the signed-in customer who placed the order
 * (opened from the Order Summary QR). It only confirms pickup of an order that is
 * already paid and never records a payment. Unsettled Cash on Pickup orders are
 * settled by the shop (partner COD `mark_collected`, or the partner status route
 * with `cashCollected: true`), so this returns 409 for them.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;

  try {
    await connectDB();
    const { id: param } = await params;
    const isObjectId = /^[0-9a-fA-F]{24}$/.test(param);
    const order = await Order.findOne(isObjectId ? { _id: param } : { orderId: param }).lean<Record<string, any> | null>();

    if (!order) {
      return NextResponse.json({ success: false, error: 'Order not found' }, { status: 404 });
    }

    if (!isOrderOwner(user, order)) {
      return NextResponse.json(
        { success: false, error: 'Sign in with the customer account that placed this order to confirm pickup.' },
        { status: 403 }
      );
    }

    if (order.status === 'completed') {
      return NextResponse.json({ success: true, alreadyCollected: true, order });
    }

    if (order.deliveryOption?.type !== 'pickup') {
      return NextResponse.json({ success: false, error: 'QR pickup verification is only for pickup orders' }, { status: 400 });
    }

    if (!['printed', 'ready_for_pickup'].includes(order.status)) {
      return NextResponse.json(
        {
          success: false,
          error:
            order.status === 'pending_cod_approval' || order.status === 'pending_payment'
              ? 'This order is not printed yet.'
              : `Order in status "${order.status}" cannot be marked collected yet.`,
        },
        { status: 409 }
      );
    }

    if (order.paymentStatus !== 'completed') {
      const isCod = order.paymentMethod === 'cod';
      const total = Number(order.pricing?.total ?? order.amount ?? 0).toLocaleString('en-IN');
      return NextResponse.json(
        {
          success: false,
          code: isCod ? 'cod_cash_unconfirmed' : 'not_paid',
          error: isCod
            ? `The shop must confirm your cash payment first. Pay ₹${total} at the counter and the shop will confirm it.`
            : 'This order is not paid yet.',
        },
        { status: 409 }
      );
    }

    const now = new Date();

    // paymentStatus is in the filter so a concurrent refund is not overwritten by a completion
    const updated = await Order.findOneAndUpdate(
      { _id: order._id, status: { $in: ['printed', 'ready_for_pickup'] }, paymentStatus: 'completed' },
      {
        $set: {
          status: 'completed',
          orderStatus: 'completed',
          deliveryVerifiedAt: now,
          deliveryVerifiedBy: user.email.toLowerCase(),
          'cod.qrVerifiedAt': now,
          'cod.qrVerifiedByEmail': user.email.toLowerCase(),
        },
      },
      { returnDocument: 'after' }
    ).lean<Record<string, any> | null>();

    if (!updated) {
      const latest = await Order.findById(order._id).lean<Record<string, any> | null>();
      if (latest?.status === 'completed') {
        return NextResponse.json({ success: true, alreadyCollected: true, order: latest });
      }
      return NextResponse.json({ success: false, error: 'Order updated meanwhile; refresh and try again' }, { status: 409 });
    }

    after(async () => {
      await syncJobFromOrderStatus(updated.orderId, 'completed', `customer:${user.email}`).catch(() => undefined);
      await postChatOrderStatusSafe(updated.orderId, 'completed');
      try {
        const conv = await ensureOrderConversation({ orderId: updated.orderId });
        await appendChatMessage({
          conversationId: conv.conversationId,
          senderType: 'system',
          senderId: user.email,
          senderName: updated.customerInfo?.name || 'Customer',
          body: `✅ Customer confirmed pickup — order #${updated.orderId} marked Collected.`,
          metadata: { kind: 'qr_collected', orderId: updated.orderId },
        });
      } catch {
        // non-blocking
      }
    });

    return NextResponse.json({ success: true, order: updated });
  } catch (error) {
    console.error('Error confirming QR pickup:', error);
    return NextResponse.json({ success: false, error: 'Could not confirm pickup' }, { status: 500 });
  }
}

