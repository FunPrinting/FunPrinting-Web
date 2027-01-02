/**
 * Orders as the shop's apps may see them. The handover code is the customer's proof
 * of delivery, so it never leaves the server towards the shop; the apps only learn
 * whether a code is required and whether it has been accepted.
 */
import { MAX_HANDOVER_ATTEMPTS } from '@/lib/partnerOrderTransitions';

/** How the shop checks a guest at pickup (shown by the shop's apps and web portal). */
export const GUEST_PICKUP_HINT = 'Guest order: ask for the pickup code first; if they don’t have it, check the name on the order.';
/**
 * Guest orders: the shop sees the guest's name and phone, and the pickup code to compare
 * with what the customer says (name as the backup). The link token hash and the guest's
 * email never go to the shop.
 */
function withGuest(o: Record<string, any>): Record<string, any> {
  if (!o?.guest || !o.guestAccess) return o;
  const { guestAccess, ...rest } = o;
  delete rest.contactEmail;
  return {
    ...rest,
    customerInfo: { ...rest.customerInfo, email: '' },
    guestPickup: { name: guestAccess.name, phone: guestAccess.phone, code: guestAccess.pickupCode, hint: GUEST_PICKUP_HINT },
  };
}
export function forPartner<T extends Record<string, any>>(order: T): T {
  const o = withGuest(typeof order?.toObject === 'function' ? order.toObject() : order) as T;
  const delivery = o?.deliveryOption;
  if (!delivery?.handover) return o;
  const { handover, ...rest } = delivery;
  return {
    ...o,
    deliveryOption: {
      ...rest,
      handover: { required: true, verified: Boolean(handover.verifiedAt), attemptsLeft: Math.max(0, MAX_HANDOVER_ATTEMPTS - (handover.attempts ?? 0)) },
    },
  };
}
