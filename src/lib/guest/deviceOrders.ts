/**
 * Guest orders remembered on this device (localStorage `fp.guestOrders`): the private
 * link token of each order placed without signing in, newest first, at most 20.
 * Shown in /my-orders for signed-out visitors and claimed after sign-in.
 */
export const GUEST_ORDERS_KEY = 'fp.guestOrders';
export const MAX_GUEST_ORDERS = 20;
export interface DeviceGuestOrder {
  id: string;
  token: string;
  createdAt: string;
}
function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}
export function getGuestOrders(): DeviceGuestOrder[] {
  const raw = storage()?.getItem(GUEST_ORDERS_KEY);
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list)
      ? list.filter((o) => o && typeof o.id === 'string' && typeof o.token === 'string').slice(0, MAX_GUEST_ORDERS)
      : [];
  } catch {
    return [];
  }
}
export function rememberGuestOrder(id: string, token: string, now = new Date()): void {
  const s = storage();
  if (!s) return;
  const rest = getGuestOrders().filter((o) => o.id !== id);
  const next = [{ id, token, createdAt: now.toISOString() }, ...rest].slice(0, MAX_GUEST_ORDERS);
  try {
    s.setItem(GUEST_ORDERS_KEY, JSON.stringify(next));
  } catch {
    // storage full or blocked: the receipt email still has the link
  }
}
export function guestTokenFor(id: string): string | null {
  return getGuestOrders().find((o) => o.id === id)?.token ?? null;
}
export function forgetGuestOrders(ids: string[]): void {
  const s = storage();
  if (!s || !ids.length) return;
  const keep = getGuestOrders().filter((o) => !ids.includes(o.id));
  try {
    s.setItem(GUEST_ORDERS_KEY, JSON.stringify(keep));
  } catch {
    // ignore
  }
}
/** Order id of a payment reference (ORD123_2 → ORD123). */
export function orderIdOfReference(ref: string): string {
  const i = ref.lastIndexOf('_');
  return i > 0 ? ref.slice(0, i) : ref;
}
