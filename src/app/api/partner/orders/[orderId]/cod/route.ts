import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import connectDB from '@/lib/mongodb';
import { resolvePartnerRequest } from '@/lib/authz';
import { appendChatMessage, ensureOrderConversation } from '@/lib/chat/service';
import { COD_PICKUP_READY_STATUSES, isCodNoShowAllowed } from '@/lib/cod';
import { createJobForOrder, announce, JobError } from '@/lib/jobs/service';
import { orderOwnerUserFilter } from '@/lib/orderOwner';
import { forPartner } from '@/lib/partnerOrderView';
import Conversation from '@/models/Conversation';
import Order from '@/models/Order';
import PrintJob from '@/models/PrintJob';
import User from '@/models/User';
import { pushCodDecision, pushOrderStatus } from '@/lib/push/notify';

const codActionSchema = z.object({
  action: z.enum(['approve', 'decline', 'no_show', 'mark_collected']),
  reason: z.string().trim().max(240).optional(),
});

/**
 * POST /api/partner/orders/[orderId]/cod
 * Partner actions for Cash on Pickup orders:
 * - approve: approves COD after chat verification and queues PrintJob
 * - decline: cancels unprinted COD request cleanly (never calls Razorpay)
 * - no_show: once printed/ready for pickup and unpaid, cancels the order and increments
 *   failedCodCount / blocks future COD for the account that placed it
 * - mark_collected: counter fallback to record cash received and complete pickup
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ orderId: string }> }
) {
  try {
    const resolved = await resolvePartnerRequest(req);
    if (resolved instanceof NextResponse) return resolved;

    const parsed = codActionSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: 'Invalid COD action' }, { status: 400 });
    }

    const { partner } = resolved;
    const partnerIdStr = String(partner._id);
    const partnerName = partner.businessName || 'Print Shop';
    const { orderId } = await params;
    const { action, reason } = parsed.data;

    await connectDB();
    const ownedBy = { $or: [{ partnerId: partnerIdStr }, { 'deliveryOption.partnerId': partnerIdStr }] };
    const order = await Order.findOne({ orderId, ...ownedBy }).lean<Record<string, any> | null>();
    if (!order) {
      return NextResponse.json({ success: false, error: 'Order not found' }, { status: 404 });
    }
    if (order.paymentMethod !== 'cod') {
      return NextResponse.json({ success: false, error: 'This action applies to Cash on Pickup orders only' }, { status: 400 });
    }

    const now = new Date();

    if (action === 'approve') {
      if (order.status !== 'pending_cod_approval') {
        return NextResponse.json({ success: false, error: `Order is already ${order.status}` }, { status: 409 });
      }
      const updated = await Order.findOneAndUpdate(
        { _id: order._id, status: 'pending_cod_approval', paymentMethod: 'cod', ...ownedBy },
        {
          $set: {
            status: 'processing',
            orderStatus: 'processing',
            'cod.approvedAt': now,
            'cod.approvedBy': `partner:${partnerIdStr}`,
          },
        },
        { returnDocument: 'after' }
      ).lean<Record<string, any> | null>();
      if (!updated) {
        return NextResponse.json({ success: false, error: 'Order changed meanwhile; refresh and try again' }, { status: 409 });
      }

      // createJobForOrder needs the order approved first (it re-reads the order), so on
      // failure put the order back to pending_cod_approval instead of leaving it stuck in
      // processing with no job. If a job was created before the error, keep the approval.
      let job: { jobId: string; status: string };
      try {
        job = await createJobForOrder(orderId, { actor: `partner:${partnerIdStr}`, paidAt: now });
      } catch (error) {
        const existingJob = await PrintJob.findOne({ orderId }).lean<{ jobId: string; status: string } | null>();
        if (!existingJob) {
          await Order.updateOne(
            { _id: order._id, status: 'processing', 'cod.approvedAt': now },
            {
              $set: { status: 'pending_cod_approval', orderStatus: order.orderStatus ?? 'pending' },
              $unset: { 'cod.approvedAt': '', 'cod.approvedBy': '' },
            }
          );
          console.error('COD approve: print job creation failed, approval rolled back:', error);
          const status = error instanceof JobError ? error.status : 500;
          return NextResponse.json(
            { success: false, error: error instanceof JobError ? error.message : 'Could not send the order to the print queue. Please try again.' },
            { status }
          );
        }
        job = existingJob;
      }
      try {
        const conv = await ensureOrderConversation({ orderId });
        await Conversation.updateOne({ conversationId: conv.conversationId }, { $set: { codApprovalStatus: 'approved' } });
        await appendChatMessage({
          conversationId: conv.conversationId,
          senderType: 'system',
          senderId: partnerIdStr,
          senderName: partnerName,
          body: `✅ Cash on Pickup approved by ${partnerName} — sent to print queue!`,
          metadata: { kind: 'cod_approved', orderId },
        });
      } catch {
        // non-blocking
      }
      pushCodDecision(orderId, 'approved');
      return NextResponse.json({ success: true, order: forPartner(updated), job: { jobId: job.jobId, status: job.status } });
    }

    if (action === 'decline') {
      if (order.status !== 'pending_cod_approval') {
        return NextResponse.json({ success: false, error: `Cannot decline order in status ${order.status}` }, { status: 409 });
      }
      const why = reason || 'Shop declined Cash on Pickup for this order';
      const updated = await Order.findOneAndUpdate(
        { _id: order._id, status: 'pending_cod_approval', paymentMethod: 'cod', ...ownedBy },
        {
          $set: {
            status: 'cancelled',
            paymentStatus: 'failed',
            'cod.rejectedAt': now,
            'cod.rejectedReason': why,
          },
        },
        { returnDocument: 'after' }
      ).lean<Record<string, any> | null>();
      if (!updated) {
        return NextResponse.json({ success: false, error: 'Order changed meanwhile' }, { status: 409 });
      }

      try {
        const conv = await ensureOrderConversation({ orderId });
        await Conversation.updateOne({ conversationId: conv.conversationId }, { $set: { codApprovalStatus: 'rejected' } });
        await appendChatMessage({
          conversationId: conv.conversationId,
          senderType: 'system',
          senderId: partnerIdStr,
          senderName: partnerName,
          body: `❌ Cash on Pickup declined: ${why}. You can still place an online Razorpay order.`,
          metadata: { kind: 'cod_declined', orderId },
        });
      } catch {
        // non-blocking
      }
      pushCodDecision(orderId, 'declined', reason);
      return NextResponse.json({ success: true, order: forPartner(updated) });
    }

    if (action === 'no_show') {
      // A no-show penalises the customer, so it is only possible once the prints were ready to collect
      if (!isCodNoShowAllowed(order)) {
        return NextResponse.json(
          {
            success: false,
            error: order.paymentStatus === 'completed'
              ? 'Cash for this order was already collected'
              : COD_PICKUP_READY_STATUSES.includes(order.status)
                ? `Order is already ${order.status}`
                : `A no-show can only be marked once the order is printed or ready for pickup (it is ${order.status})`,
          },
          { status: 409 }
        );
      }
      const why = reason || 'Customer did not collect COD order';
      const updated = await Order.findOneAndUpdate(
        { _id: order._id, status: { $in: [...COD_PICKUP_READY_STATUSES] }, paymentStatus: { $ne: 'completed' }, ...ownedBy },
        {
          $set: {
            status: 'cancelled',
            paymentStatus: 'failed',
            'cod.rejectedAt': now,
            'cod.rejectedReason': why,
            'cod.noShowMarkedAt': now,
          },
        },
        { returnDocument: 'after' }
      ).lean<Record<string, any> | null>();
      if (!updated) {
        return NextResponse.json({ success: false, error: 'Order changed meanwhile' }, { status: 409 });
      }

      const job = await PrintJob.findOneAndUpdate(
        { orderId, status: { $nin: ['cancelled', 'printed'] } },
        {
          $set: { status: 'cancelled' },
          $unset: { claim: '', acceptBy: '', refundBy: '' },
          $inc: { version: 1 },
          $push: { history: { at: now, type: 'cancelled', actor: `partner:${partnerIdStr}`, detail: 'COD no-show' } },
        },
        { returnDocument: 'after' }
      ).lean<{ partnerId?: string } | null>();
      if (job?.partnerId) await announce(job as never, job.partnerId, 'cancelled').catch(() => undefined);

      // Penalise the account that placed the order (userId; older orders: account email)
      const owner = orderOwnerUserFilter(order);
      if (owner) {
        await User.updateOne(owner, { $inc: { failedCodCount: 1 }, $set: { codBlocked: true } });
      }

      try {
        const conv = await ensureOrderConversation({ orderId });
        await Conversation.updateOne({ conversationId: conv.conversationId }, { $set: { codApprovalStatus: 'rejected', status: 'resolved' } });
        await appendChatMessage({
          conversationId: conv.conversationId,
          senderType: 'system',
          senderId: partnerIdStr,
          senderName: partnerName,
          body: `⚠️ Order #${orderId} marked as COD no-show. Future Cash on Pickup orders are disabled for this account.`,
          metadata: { kind: 'cod_no_show', orderId },
        });
      } catch {
        // non-blocking
      }
      pushOrderStatus(orderId, 'cancelled', { reason: 'You did not collect it, so Cash on Pickup is now turned off for your account.' });

      return NextResponse.json({ success: true, order: forPartner(updated) });
    }

    // mark_collected (partner counter fallback)
    if (!['printed', 'ready_for_pickup'].includes(order.status)) {
      return NextResponse.json({ success: false, error: 'Order must be printed or ready for pickup first' }, { status: 409 });
    }
    const collectedTotal = order.pricing?.total ?? order.amount;
    const updated = await Order.findOneAndUpdate(
      { _id: order._id, status: { $in: ['printed', 'ready_for_pickup'] }, ...ownedBy },
      {
        $set: {
          status: 'completed',
          orderStatus: 'completed',
          paymentStatus: 'completed',
          amountPaid: collectedTotal,
          paidAt: now,
          'cod.cashCollectedAt': now,
          'cod.cashCollectedBy': `partner:${partnerIdStr}`,
        },
      },
      { returnDocument: 'after' }
    ).lean<Record<string, any> | null>();

    if (!updated) {
      return NextResponse.json({ success: false, error: 'Order changed meanwhile' }, { status: 409 });
    }

    try {
      const conv = await ensureOrderConversation({ orderId });
      await appendChatMessage({
        conversationId: conv.conversationId,
        senderType: 'system',
        senderId: partnerIdStr,
        senderName: partnerName,
        body: `✅ Shop confirmed cash payment of ₹${collectedTotal} and marked order #${orderId} Collected.`,
        metadata: { kind: 'cod_collected_manual', orderId },
      });
    } catch {
      // non-blocking
    }
    pushOrderStatus(orderId, 'completed');

    return NextResponse.json({ success: true, order: forPartner(updated) });
  } catch (error) {
    console.error('Error handling COD action:', error);
    return NextResponse.json({ success: false, error: 'COD action failed' }, { status: 500 });
  }
}

