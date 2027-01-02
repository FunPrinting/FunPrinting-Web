import 'server-only';
import connectDB from '@/lib/mongodb';
import Order from '@/models/Order';
import Payment from '@/models/Payment';
import User from '@/models/User';
import { guestTokenMatches } from '@/lib/guest/token';
import { logger } from '@/lib/logger';
/**
 * Guest orders become the account's orders when the customer signs in:
 *
 * - by verified email: guest orders whose email equals the account's verified email;
 *   (User.phone is not verified, so phones are never used for this);
 * - by device token: the browser posts the private link tokens it kept (fp.guestOrders).
 *
 * Idempotent: only unclaimed guest orders (no userId) are changed.
 */
interface Account {
  id: string;
  email: string;
}
async function attach(filter: Record<string, unknown>, account: Account): Promise<string[]> {
  const orders = await Order.find({ ...filter, guest: true, $or: [{ userId: { $exists: false } }, { userId: null }, { userId: '' }] })
    .select('orderId')
    .lean<Array<{ orderId: string }>>();
  const claimed: string[] = [];
  for (const o of orders) {
    const res = await Order.updateOne(
      { orderId: o.orderId, guest: true, $or: [{ userId: { $exists: false } }, { userId: null }, { userId: '' }] },
      // The owner email becomes the account's, so My orders lists it; checkoutKey is
      // dropped so it can't collide with the account's own checkout keys
      { $set: { userId: account.id, 'customerInfo.email': account.email, 'guestAccess.claimedAt': new Date() }, $unset: { checkoutKey: '' } }
    );
    if (res.modifiedCount) {
      claimed.push(o.orderId);
      await Payment.updateMany({ orderId: o.orderId, guest: true }, { $set: { userId: account.id } });
    }
  }
  return claimed;
}
/** Attaches guest orders placed with this account's verified email. */
export async function linkGuestOrdersByEmail(userId: string): Promise<string[]> {
  if (!/^[0-9a-fA-F]{24}$/.test(userId)) return [];
  await connectDB();
  const user = await User.findById(userId).select('email emailVerified').lean<{ email: string; emailVerified?: boolean } | null>();
  if (!user?.emailVerified) return [];
  const email = user.email.toLowerCase();
  const claimed = await attach({ 'guestAccess.email': email }, { id: userId, email });
  if (claimed.length) logger.info({ userId, count: claimed.length }, 'guest orders linked by verified email');
  return claimed;
}
/** Attaches the guest orders whose private link tokens this browser kept. */
export async function claimGuestOrdersByToken(account: Account, tokens: Array<{ id: string; token: string }>): Promise<string[]> {
  await connectDB();
  const claimed: string[] = [];
  for (const { id, token } of tokens.slice(0, 20)) {
    const order = await Order.findOne({ orderId: id, guest: true }).select('orderId userId guestAccess.tokenHash').lean<{ orderId: string; userId?: string; guestAccess?: { tokenHash?: string } } | null>();
    if (!order || !guestTokenMatches(token, order.guestAccess?.tokenHash)) continue;
    if (order.userId) {
      if (order.userId === account.id) claimed.push(order.orderId);
      continue;
    }
    claimed.push(...(await attach({ orderId: order.orderId }, account)));
  }
  return claimed;
}
