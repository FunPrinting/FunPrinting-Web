/**
 * Who owns an order.
 *
 * New orders store the signed-in account as `userId` (User._id) and
 * `customerInfo.email` (that account's email). Orders created before this only
 * have `customerInfo.email`, so the email is the fallback.
 */

export interface OrderOwnerFields {
  userId?: string | null;
  customerInfo?: { email?: string | null } | null;
}

export function orderOwnerEmail(order: OrderOwnerFields | null | undefined): string {
  return String(order?.customerInfo?.email || '').trim().toLowerCase();
}

/** True if `user` is the account that placed `order`. Admin access is not included. */
export function isOrderOwner(
  user: { id?: string | null; email?: string | null } | null | undefined,
  order: OrderOwnerFields | null | undefined
): boolean {
  if (!user || !order) return false;
  const orderUserId = order.userId ? String(order.userId) : '';
  if (orderUserId && user.id) return orderUserId === String(user.id);
  const ownerEmail = orderOwnerEmail(order);
  return Boolean(ownerEmail && user.email && ownerEmail === user.email.trim().toLowerCase());
}

/**
 * Filter for the User document to penalise for this order (COD no-show):
 * the account that placed it, never an email typed into the form.
 */
export function orderOwnerUserFilter(order: OrderOwnerFields): { _id: string } | { email: string } | null {
  const orderUserId = order.userId ? String(order.userId) : '';
  if (/^[0-9a-fA-F]{24}$/.test(orderUserId)) return { _id: orderUserId };
  const email = orderOwnerEmail(order);
  return email ? { email } : null;
}
