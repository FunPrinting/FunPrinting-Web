import 'server-only';
import connectDB from '@/lib/mongodb';
import Payment, { type IPayment } from '@/models/Payment';
import Order from '@/models/Order';
import CreatorEarning from '@/models/CreatorEarning';
import { refundPayment, releaseTransfer, fetchPaymentTransfers, reverseTransfer } from '@/lib/payments/razorpayApi';
import { logger } from '@/lib/logger';
import { flagForReview } from '@/lib/payments/fulfil';
import { paiseToRupees, rupeesToPaise } from '@/lib/payments/money';

export class RefundError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
    this.name = 'RefundError';
  }
}

/**
 * Starts a refund through Razorpay. The money movement is confirmed later by the
 * `refund.processed` webhook (applyRefundProcessed). A held partner transfer is
 * reversed first so the partner share comes back; a template creator's transfer is
 * reversed pro rata (reverseCreatorShare).
 */
export async function startRefund(referenceId: string, opts: { amountPaise?: number; reason: string; actor: string }): Promise<{ refundId: string; amount: number }> {
  await connectDB();
  const p = await Payment.findOne({ referenceId }).lean<IPayment | null>();
  if (!p) throw new RefundError('Payment not found', 404);
  if (!p.razorpay.paymentId || !['paid', 'partially_refunded'].includes(p.status)) {
    throw new RefundError(`Payment is ${p.status}; only paid payments can be refunded`);
  }
  const pending = (p.razorpay.refundIds ?? []).filter((id) => !(p.razorpay.processedRefundIds ?? []).includes(id));
  if (pending.length) {
    // Not yet confirmed by Razorpay; starting another could refund twice
    throw new RefundError(`A refund is already in progress (${pending.join(', ')})`, 409);
  }
  const paid = p.amountPaid ?? p.amounts.total;
  const remaining = paid - (p.amountRefunded ?? 0);
  // Refund subtotal (the order amount we received), retaining the non-refundable processing fee to avoid business loss
  const defaultRefund = Math.min(p.amounts.subtotal ?? remaining, remaining);
  const amount = opts.amountPaise ?? defaultRefund;
  if (!Number.isInteger(amount) || amount < 100 || amount > remaining) {
    throw new RefundError(`Refund must be between ₹1 and ₹${(remaining / 100).toFixed(2)}`);
  }

  const reason = (opts?.reason || 'Order cancelled').slice(0, 200);
  const actor = (opts?.actor || 'system').slice(0, 100);
  // The creator's Route share comes back first, pro rata (the partner one via reverse_all)
  if (p.creatorAccountId && p.amounts.creatorShare) await reverseCreatorShare(p, amount, { reason, actor });
  const refund = await refundPayment(p.razorpay.paymentId, amount, {
    notes: { referenceId, reason, actor },
    reverseAll: Boolean(p.razorpay.transferId || p.partnerAccountId),
  });
  await Payment.updateOne(
    { _id: p._id },
    {
      $addToSet: { 'razorpay.refundIds': refund.id },
      $push: { events: { at: new Date(), type: 'refund_started', source: 'admin', detail: `${refund.id} ${amount} paise by ${actor}: ${reason}`.slice(0, 300) } },
    }
  );
  logger.info({ referenceId, refundId: refund.id, amount }, 'refund started');

  // If Razorpay processed the refund immediately, apply it right now without waiting for a webhook
  if (refund.status === 'processed') {
    await applyRefundProcessed({ id: refund.id, payment_id: p.razorpay.paymentId, amount: refund.amount || amount });
  }

  return { refundId: refund.id, amount };
}

/**
 * The creator share the creator keeps after refunds totalling `refundedPaise`: the same rule
 * as adjustCreatorEarning. Refunding the whole subtotal (or more) keeps nothing; a partial
 * refund keeps `share × (paid − refunded) / paid`.
 */
export function creatorShareKept(p: Pick<IPayment, 'amounts' | 'amountPaid'>, refundedPaise: number): number {
  const share = p.amounts.creatorShare ?? 0;
  const paid = p.amountPaid ?? p.amounts.total;
  if (!share || paid <= 0 || refundedPaise >= (p.amounts.subtotal ?? paid)) return 0;
  return Math.round((share * Math.max(0, paid - refundedPaise)) / paid);
}

/**
 * Takes the refunded part of the creator's Route transfer back before the customer is
 * refunded (Razorpay transfer reversal). Works whether the transfer is still held or was
 * released. A failed reversal does not block the customer's refund: the payment is flagged
 * with the amount to recover from the creator.
 */
async function reverseCreatorShare(p: IPayment, refundPaise: number, ctx: { reason: string; actor: string }) {
  const share = p.amounts.creatorShare ?? 0;
  const already = p.razorpay.creatorTransferReversed ?? 0;
  const kept = creatorShareKept(p, (p.amountRefunded ?? 0) + refundPaise);
  const reverse = share - already - kept;
  if (reverse <= 0) return;
  try {
    let transferId = p.razorpay.creatorTransferId;
    if (!transferId) {
      transferId = (await fetchPaymentTransfers(p.razorpay.paymentId!)).find((t) => t.recipient === p.creatorAccountId)?.id;
      if (!transferId) throw new Error('creator transfer not found on the payment');
    }
    const reversal = await reverseTransfer(transferId, reverse, { referenceId: p.referenceId, reason: ctx.reason });
    await Payment.updateOne(
      { _id: p._id },
      {
        $set: { 'razorpay.creatorTransferId': transferId },
        $inc: { 'razorpay.creatorTransferReversed': reverse },
        $push: { events: { at: new Date(), type: 'creator_transfer_reversed', source: 'admin', detail: `${reversal.id} ${reverse} paise of ${transferId} by ${ctx.actor}`.slice(0, 300) } },
      }
    );
    logger.info({ referenceId: p.referenceId, transferId, reversalId: reversal.id, amount: reverse }, 'creator transfer reversed');
  } catch (error) {
    logger.error({ err: error, referenceId: p.referenceId }, 'creator transfer reversal failed');
    await flagForReview(p._id, `Creator transfer reversal of ₹${paiseToRupees(reverse)} failed (${error instanceof Error ? error.message : String(error)}); recover it from the creator`);
  }
}

/**
 * Refund decided by the system (customer choice, deadline, shop declined). The
 * request is saved first; if Razorpay fails, the reconcile job retries it, so a
 * refund is never silently dropped. Returns the refund id, or null if it will retry.
 */
export async function requestRefund(referenceId: string, opts: { amountPaise?: number; reason?: string; actor?: string }): Promise<string | null> {
  await connectDB();
  const reason = (opts?.reason || 'Order cancelled').slice(0, 200);
  const actor = (opts?.actor || 'system').slice(0, 100);
  await Payment.updateOne(
    { referenceId, $or: [{ refundRequest: { $exists: false } }, { 'refundRequest.refundId': { $exists: false } }] },
    { $set: { refundRequest: { reason, actor, at: new Date(), attempts: 0, amountPaise: opts.amountPaise } } }
  );
  return processRefundRequest(referenceId);
}

export async function processRefundRequest(referenceId: string): Promise<string | null> {
  const p = await Payment.findOne({ referenceId }).lean<IPayment | null>();
  if (!p?.refundRequest || p.refundRequest.refundId) return p?.refundRequest?.refundId ?? null;
  if (p.status === 'refunded' || p.status === 'partially_refunded') return null;
  const reason = (p.refundRequest.reason || 'Order cancelled').slice(0, 200);
  const actor = (p.refundRequest.actor || 'system').slice(0, 100);
  try {
    const { refundId } = await startRefund(referenceId, { amountPaise: p.refundRequest.amountPaise, reason, actor });
    await Payment.updateOne({ _id: p._id }, { $set: { 'refundRequest.refundId': refundId }, $inc: { 'refundRequest.attempts': 1 } });
    return refundId;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await Payment.updateOne({ _id: p._id }, { $set: { 'refundRequest.lastError': message.slice(0, 300) }, $inc: { 'refundRequest.attempts': 1 } });
    // Shown in /admin/errors; the reconcile job retries
    logger.error({ err: error, referenceId }, 'refund request failed; will retry');
    return null;
  }
}

/**
 * refund.processed (webhook or reconcile). Idempotent per refund id, and safe when
 * two refunds are confirmed at the same time: the amount is added atomically.
 */
export async function applyRefundProcessed(refund: { id: string; payment_id: string; amount: number }): Promise<boolean> {
  await connectDB();
  const updated = await Payment.findOneAndUpdate(
    { 'razorpay.paymentId': refund.payment_id, 'razorpay.processedRefundIds': { $ne: refund.id } },
    {
      $inc: { amountRefunded: refund.amount },
      $addToSet: { 'razorpay.processedRefundIds': refund.id, 'razorpay.refundIds': refund.id },
      $push: { events: { at: new Date(), type: 'refund_processed', source: 'webhook', detail: `${refund.id} ${refund.amount}` } },
    },
    { returnDocument: 'after' }
  );
  if (!updated) return Boolean(await Payment.exists({ 'razorpay.paymentId': refund.payment_id }));

  const paid = updated.amountPaid ?? updated.amounts.total;
  const isFullOrSubtotal = (updated.amountRefunded ?? 0) >= (updated.amounts.subtotal ?? paid);
  const status = (updated.amountRefunded ?? 0) >= paid ? 'refunded' : isFullOrSubtotal ? 'refunded' : 'partially_refunded';
  await Payment.updateOne({ _id: updated._id }, { $set: { status } });

  if (status === 'refunded' || status === 'partially_refunded') {
    if (updated.orderId) {
      const res = await Order.updateOne({ orderId: updated.orderId, paymentRef: updated.referenceId }, { $set: { paymentStatus: 'refunded', status: 'refunded' } });
      if (res.modifiedCount) {
        // Customer app notification (once per order, shared with "cancelled")
        const { pushOrderStatus } = await import('@/lib/push/notify');
        pushOrderStatus(updated.orderId, 'refunded');
      }
    }
    if (updated.orderId) {
      // A refunded order must not be printed
      const { cancelJobAfterRefund } = await import('@/lib/jobs/deadlines');
      await cancelJobAfterRefund(updated.orderId).catch((error) => logger.error({ err: error, orderId: updated.orderId }, 'could not cancel job after refund'));
    }
    if (updated.purpose === 'template') {
      await adjustCreatorEarning(updated._id, refund, status === 'refunded' ? null : { paid, refunded: updated.amountRefunded ?? 0 });
    }
  }
  return true;
}

/**
 * The creator's share follows the refund. Full refund: the earning is cancelled.
 * Partial refund: the earning keeps the part of the sale that was not refunded,
 * `originalAmount × (1 − refunded / paid)`, computed in paise from the original amount,
 * so webhook retries and later partial refunds give the same result. A `transferred`
 * earning (Route) follows the same rule: startRefund already reversed that part of the
 * transfer. An earning paid out by hand (or being paid) can't be changed: the payment is
 * flagged with the amount to recover from the creator.
 */
async function adjustCreatorEarning(paymentDocId: unknown, refund: { id: string; payment_id: string }, partial: { paid: number; refunded: number } | null) {
  const earnings = await CreatorEarning.find({ razorpayPaymentId: refund.payment_id, status: { $ne: 'cancelled' } })
    .select('_id status amount originalAmount')
    .lean<Array<{ _id: unknown; status: string; amount: number; originalAmount?: number }>>();
  for (const e of earnings) {
    const original = e.originalAmount ?? e.amount;
    const originalPaise = rupeesToPaise(original);
    const keptPaise = partial && partial.paid > 0 ? Math.round((originalPaise * Math.max(0, partial.paid - partial.refunded)) / partial.paid) : 0;
    const owed = e.status === 'pending' || e.status === 'failed' || e.status === 'transferred';
    if (owed) {
      const set = keptPaise > 0
        ? { amount: paiseToRupees(keptPaise), originalAmount: original, notes: `Partly refunded (${refund.id}): ₹${paiseToRupees(keptPaise)} of ₹${original}` }
        : { status: 'cancelled', notes: `Refunded (${refund.id})` };
      // Only ever lowers the amount, so an older refund confirmed late can't raise it again
      await CreatorEarning.updateOne({ _id: e._id, status: { $in: ['pending', 'failed', 'transferred'] }, ...(keptPaise > 0 ? { amount: { $gt: paiseToRupees(keptPaise) } } : {}) }, { $set: set });
    } else {
      // Already paid out (or being paid): the money has to be recovered by hand
      const recoverPaise = Math.max(0, rupeesToPaise(e.amount) - keptPaise);
      if (recoverPaise > 0) {
        await flagForReview(paymentDocId, `Refund ${refund.id} for a template sale whose creator earning ${String(e._id)} is already ${e.status}; recover ₹${paiseToRupees(recoverPaise)} from the creator`);
      }
    }
  }
}

/**
 * Releases the partner's held Route transfer once their job is printed. Safe to call
 * more than once and a no-op when the payment has no transfer.
 */
export async function releasePartnerTransfer(referenceId: string): Promise<'released' | 'none' | 'already'> {
  await connectDB();
  const p = await Payment.findOne({ referenceId });
  // Never release the partner share of a refunded payment (the refund reverses it)
  if (!p || p.status !== 'paid' || !p.partnerAccountId || !p.razorpay.paymentId) return 'none';
  if (p.razorpay.transferReleased) return 'already';

  let transferId = p.razorpay.transferId;
  if (!transferId) {
    const transfers = await fetchPaymentTransfers(p.razorpay.paymentId);
    transferId = transfers.find((t) => t.recipient === p.partnerAccountId)?.id;
    if (!transferId) return 'none';
  }
  await releaseTransfer(transferId);
  p.razorpay.transferId = transferId;
  p.razorpay.transferReleased = true;
  p.events.push({ at: new Date(), type: 'transfer_released', source: 'system', detail: transferId });
  await p.save();
  return 'released';
}

/**
 * Releases the creator's held Route transfer once the buyer's document is generated
 * (POST /api/templates/generate-fill-pdf, and the reconcile job as a fallback). Safe to
 * call more than once; a no-op without a creator transfer, or once it is fully reversed.
 */
export async function releaseCreatorTransfer(referenceId: string): Promise<'released' | 'none' | 'already'> {
  await connectDB();
  const p = await Payment.findOne({ referenceId }).lean<IPayment | null>();
  if (!p || p.purpose !== 'template' || !['paid', 'partially_refunded'].includes(p.status) || !p.creatorAccountId || !p.razorpay.paymentId) return 'none';
  if (p.razorpay.creatorTransferReleased) return 'already';
  if ((p.razorpay.creatorTransferReversed ?? 0) >= (p.amounts.creatorShare ?? 0)) return 'none';
  let transferId = p.razorpay.creatorTransferId;
  if (!transferId) {
    transferId = (await fetchPaymentTransfers(p.razorpay.paymentId)).find((t) => t.recipient === p.creatorAccountId)?.id;
    if (!transferId) return 'none';
  }
  await releaseTransfer(transferId);
  const now = new Date();
  await Payment.updateOne(
    { _id: p._id },
    { $set: { 'razorpay.creatorTransferId': transferId, 'razorpay.creatorTransferReleased': true }, $push: { events: { at: now, type: 'creator_transfer_released', source: 'system', detail: transferId } } }
  );
  await CreatorEarning.updateOne({ razorpayPaymentId: p.razorpay.paymentId }, { $set: { razorpayTransferId: transferId, transferReleasedAt: now } });
  return 'released';
}
