import { NextRequest, NextResponse } from 'next/server';
import connectDB from '@/lib/mongodb';
import Order from '@/models/Order';
import Partner from '@/models/Partner';
import { requireUser, canAccessOrder, getCustomerUser, type SessionUser } from '@/lib/authz';
import { guestTokenFrom, guestTokenMatches } from '@/lib/guest/token';
import Payment from '@/models/Payment';
import { cancelPaymentLink } from '@/lib/payments/razorpayApi';
import { syncPaymentFromRazorpay } from '@/lib/payments/reconcile';
import { releaseFirstOrderDiscount } from '@/lib/payments/firstOrder';

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireUser(request);
  if (auth instanceof NextResponse) return auth;

  try {
    await connectDB();
    
    const { id: orderId } = await params;
    console.log(`🗑️ Attempting to delete order with ID: ${orderId}`);
    
    // Find the order
    const isObjectId = /^[0-9a-fA-F]{24}$/.test(orderId);
    const query = isObjectId ? { _id: orderId } : { orderId: orderId };
    const order = await Order.findOne(query);
    
    if (!order) {
      console.log(`❌ Order not found with ID: ${orderId}`);
      return NextResponse.json(
        { success: false, error: 'Order not found' },
        { status: 404 }
      );
    }

    // Only the order owner or an admin may access this order.
    // Respond 404 (not 403) so order IDs cannot be probed.
    if (!canAccessOrder(auth, order)) {
      return NextResponse.json(
        { success: false, error: 'Order not found' },
        { status: 404 }
      );
    }

    console.log(`📋 Found order: ${order.orderId}, paymentStatus: ${order.paymentStatus}, status: ${order.status}`);

    const canCancelPending =
      (order.paymentStatus === 'pending' && order.status === 'pending_payment') ||
      (order.paymentMethod === 'cod' && order.status === 'pending_cod_approval');
    if (!canCancelPending) {
      console.log(`❌ Order ${order.orderId} cannot be deleted - not in pending state`);
      return NextResponse.json(
        { success: false, error: 'Only unapproved or pending payment orders can be cancelled' },
        { status: 400 }
      );
    }

    if (order.paymentMethod === 'cod') {
      await Order.updateOne(
        { _id: order._id, status: 'pending_cod_approval' },
        { $set: { status: 'cancelled', paymentStatus: 'failed', 'cod.rejectedAt': new Date(), 'cod.rejectedReason': 'Cancelled by customer' } }
      );
      return NextResponse.json({ success: true, message: 'COD order cancelled' });
    }

    // Close any open payment link first, so the cancelled order can't be paid
    const open = await Payment.find({ orderId: order.orderId, status: 'created' }).select('referenceId razorpay.paymentLinkId').lean<Array<{ _id: unknown; referenceId: string; razorpay: { paymentLinkId?: string } }>>();
    for (const attempt of open) {
      try {
        if (attempt.razorpay.paymentLinkId) await cancelPaymentLink(attempt.razorpay.paymentLinkId);
        await Payment.updateOne({ _id: attempt._id as never, status: 'created' }, { $set: { status: 'cancelled' } });
      } catch {
        // Razorpay refuses to cancel a link that was just paid
        const status = await syncPaymentFromRazorpay(attempt.referenceId, 'return').catch(() => null);
        if (status === 'paid') {
          return NextResponse.json({ success: false, error: 'This order was just paid, so it can no longer be cancelled.' }, { status: 409 });
        }
      }
    }

    // Kept (not deleted) so a payment that still arrives finds its order and is reviewed
    await Order.updateOne({ _id: order._id, status: 'pending_payment' }, { $set: { status: 'cancelled', paymentStatus: 'failed' } });
    await releaseFirstOrderDiscount(order.orderId).catch(() => undefined);
    console.log(`✅ Order ${order.orderId} cancelled by user`);

    return NextResponse.json({
      success: true,
      message: 'Order cancelled'
    });

  } catch (error) {
    console.error('Error deleting order:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to delete order' },
      { status: 500 }
    );
  }
}

/** Order fields never sent to the browser (the guest token hash and its sealed copy). */
function publicOrder(order: { toObject: () => Record<string, any> }) {
  const o = order.toObject();
  if (o.guestAccess) {
    const rest = { ...o.guestAccess };
    delete rest.tokenHash;
    delete rest.tokenSealed;
    o.guestAccess = rest;
  }
  return o;
}

/**
 * GET /api/orders/[id] — the owner (or an admin) sees the order; a guest sees it with the
 * private link token (`x-guest-token` header, or `?t=`), compared in constant time
 * against the stored hash. Anything else is 404.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guestToken = guestTokenFrom(request);
  let auth: SessionUser | null = null;
  if (!guestToken) {
    const required = await requireUser(request);
    if (required instanceof NextResponse) return required;
    auth = required;
  } else {
    auth = await getCustomerUser(request);
  }

  try {
    await connectDB();
    
    const { id: orderIdParam } = await params;
    
    // Find the order
    const isObjectId = /^[0-9a-fA-F]{24}$/.test(orderIdParam);
    const query = isObjectId ? { _id: orderIdParam } : { orderId: orderIdParam };
    const order = await Order.findOne(query);
    
    if (!order) {
      return NextResponse.json(
        { success: false, error: 'Order not found' },
        { status: 404 }
      );
    }

    // Only the order owner, an admin, or the holder of the guest link may access this order.
    // Respond 404 (not 403) so order IDs cannot be probed.
    const viaToken = Boolean(guestToken && order.guest && guestTokenMatches(guestToken, order.guestAccess?.tokenHash));
    if (!viaToken && !canAccessOrder(auth, order)) {
      return NextResponse.json(
        { success: false, error: 'Order not found' },
        { status: 404 }
      );
    }

    // Find the partner if partnerId exists
    let partnerInfo = null;
    const partnerId = order.partnerId || order.deliveryOption?.partnerId;
    if (partnerId) {
      const partner = await Partner.findById(partnerId);
      if (partner) {
        partnerInfo = {
          businessName: partner.businessName,
          email: partner.email,
          phoneNumbers: partner.phoneNumbers,
          deliveryPoints: partner.deliveryPoints,
          address: partner.address,
          location: partner.location,
        };
      }
    }

    return NextResponse.json({
      success: true,
      order: {
        ...publicOrder(order),
        partnerInfo
      },
      ...(viaToken ? { guestView: true } : {})
    });

  } catch (error) {
    console.error('Error fetching order:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch order' },
      { status: 500 }
    );
  }
}