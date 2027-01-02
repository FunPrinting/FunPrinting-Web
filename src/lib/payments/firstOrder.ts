import 'server-only';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';
import Order from '@/models/Order';
import type { SessionUser } from '@/lib/authz';
import { normaliseIndianPhone } from '@/lib/guest/validation';
import { logger } from '@/lib/logger';
/**
 * First-order sign-in discount: who may have it, and the once-only claim.
 *
 * Eligible: a signed-in account with a verified email, no paid order before (paid,
 * completed or refunded all count), its phone (if any) not used for a discounted order,
 * and no claim on the account. Online print orders only (checkout decides that).
 *
 * The claim is a conditional update of User.firstOrderDiscount, so two parallel
 * checkouts cannot both get it. It is released when the payment fails or expires unpaid,
 * and kept after a refund.
 */
export type IneligibleReason = 'sign_in' | 'verify_email' | 'used' | 'phone_used' | 'cod' | 'template';
export const INELIGIBLE_TEXT: Record<IneligibleReason, string> = {
  sign_in: 'Sign in to get the first-order offer.',
  verify_email: 'Verify your email to get the first-order offer.',
  used: 'The first-order offer is for your first paid order.',
  phone_used: 'The first-order offer was already used with this phone number.',
  cod: 'The first-order offer is for online payment only.',
  template: 'The first-order offer is for print orders only.',
};
interface UserForDiscount {
  _id: unknown;
  email: string;
  emailVerified?: boolean;
  phone?: string;
  firstOrderDiscount?: { claimedAt?: Date };
}
async function findUser(user: SessionUser): Promise<UserForDiscount | null> {
  const byId = /^[0-9a-fA-F]{24}$/.test(user.id) ? await User.findById(user.id).select('email emailVerified phone firstOrderDiscount').lean<UserForDiscount | null>() : null;
  return byId ?? (await User.findOne({ email: user.email.toLowerCase() }).select('email emailVerified phone firstOrderDiscount').lean<UserForDiscount | null>());
}
export async function firstOrderEligibility(user: SessionUser | null): Promise<{ eligible: true; userId: string; phone?: string } | { eligible: false; reason: IneligibleReason }> {
  if (!user) return { eligible: false, reason: 'sign_in' };
  await connectDB();
  const doc = await findUser(user);
  if (!doc) return { eligible: false, reason: 'sign_in' };
  if (!doc.emailVerified) return { eligible: false, reason: 'verify_email' };
  if (doc.firstOrderDiscount?.claimedAt) return { eligible: false, reason: 'used' };
  const userId = String(doc._id);
  const email = doc.email.toLowerCase();
  const paidBefore = await Order.exists({
    $and: [
      { $or: [{ userId }, { 'customerInfo.email': email }] },
      { $or: [{ paymentStatus: { $in: ['completed', 'refunded'] } }, { status: { $in: ['paid', 'completed', 'refunded'] } }] },
    ],
  });
  if (paidBefore) return { eligible: false, reason: 'used' };
  const phone = doc.phone ? normaliseIndianPhone(doc.phone) ?? undefined : undefined;
  if (phone) {
    const phoneUsed = await Order.exists({ 'discount.kind': 'first_order', 'discount.phone': phone, 'discount.released': { $ne: true }, userId: { $ne: userId } });
    if (phoneUsed) return { eligible: false, reason: 'phone_used' };
  }
  return { eligible: true, userId, phone };
}
/** Takes the account's one discount for this checkout key; false if it was already taken. */
export async function claimFirstOrderDiscount(userId: string, key: string): Promise<boolean> {
  const res = await User.updateOne(
    { _id: userId, emailVerified: true, 'firstOrderDiscount.claimedAt': { $exists: false } },
    { $set: { firstOrderDiscount: { claimedAt: new Date(), key } } }
  );
  return res.modifiedCount === 1;
}
export async function attachClaimToOrder(userId: string, key: string, orderId: string): Promise<void> {
  await User.updateOne({ _id: userId, 'firstOrderDiscount.key': key }, { $set: { 'firstOrderDiscount.orderId': orderId } });
}
/** Gives a claim back (checkout failed before the order existed). */
export async function releaseClaimByKey(userId: string, key: string): Promise<void> {
  await User.updateOne({ _id: userId, 'firstOrderDiscount.key': key, 'firstOrderDiscount.paidAt': { $exists: false } }, { $unset: { firstOrderDiscount: '' } });
}
/**
 * The order's payment failed or expired unpaid: the account may use the offer again.
 * Never releases a paid (or refunded) order's discount.
 */
export async function releaseFirstOrderDiscount(orderId: string | undefined): Promise<boolean> {
  if (!orderId) return false;
  const order = await Order.findOne({ orderId, 'discount.kind': 'first_order' }).select('paymentStatus status userId').lean<{ paymentStatus?: string; status?: string; userId?: string } | null>();
  if (!order || order.paymentStatus === 'completed' || order.paymentStatus === 'refunded') return false;
  const res = await User.updateOne(
    { 'firstOrderDiscount.orderId': orderId, 'firstOrderDiscount.paidAt': { $exists: false } },
    { $unset: { firstOrderDiscount: '' } }
  );
  await Order.updateOne({ orderId, paymentStatus: { $nin: ['completed', 'refunded'] } }, { $set: { 'discount.released': true } });
  if (res.modifiedCount) logger.info({ orderId }, 'first-order discount released');
  return res.modifiedCount > 0;
}
/** Payment settled: the discount is used for good (even if it was released after a late payment). */
export async function markFirstOrderDiscountPaid(userId: string | undefined, orderId: string | undefined): Promise<void> {
  if (!userId || !orderId || !/^[0-9a-fA-F]{24}$/.test(userId)) return;
  const now = new Date();
  const kept = await User.updateOne({ _id: userId, 'firstOrderDiscount.orderId': orderId }, { $set: { 'firstOrderDiscount.paidAt': now } });
  if (!kept.modifiedCount) {
    const res = await User.updateOne(
      { _id: userId, 'firstOrderDiscount.claimedAt': { $exists: false } },
      { $set: { firstOrderDiscount: { claimedAt: now, key: `paid:${orderId}`, orderId, paidAt: now } } }
    );
    if (!res.modifiedCount) logger.warn({ orderId }, 'first-order discount paid after the account used it elsewhere');
  }
  await Order.updateOne({ orderId }, { $unset: { 'discount.released': '' } });
}
