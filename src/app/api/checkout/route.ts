import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getCustomerUser, hasCustomerBearer, requireUser, type SessionUser } from '@/lib/authz';
import { withRequestLogger } from '@/lib/logger';
import { checkRateLimit, getClientIdentifier, orderCreationRateLimit } from '@/lib/ratelimit';
import { createPrintCheckout, guestCheckoutSchema, printCheckoutSchema } from '@/lib/payments/checkout';
import { paymentErrorResponse } from '@/lib/payments/http';
import { guestOwnerEmail } from '@/lib/guest/token';
import { guestReceiptOwner, readGuestId } from '@/lib/guest/session';
export const runtime = 'nodejs';
export const maxDuration = 30;
function badRequest(error: z.ZodError) {
  const first = error.issues[0];
  return NextResponse.json(
    { success: false, error: first ? `${first.path.join('.') || 'request'}: ${first.message}` : 'Invalid request' },
    { status: 400 }
  );
}
/**
 * POST /api/checkout — start paying for a print order.
 *
 * Signed in (session or customer app token): body printCheckoutSchema.
 * Signed out: body with `guest: { name, phone, email? }` instead of `customerInfo`;
 * online payment only (Cash on Pickup needs sign-in: 401). Guests are rate limited by IP.
 *
 * Returns { referenceId, paymentUrl, orderId, amounts, discount?, guestToken?, guestOrderUrl? }
 * with amounts in paise; the browser redirects to paymentUrl (a Razorpay Payment Link).
 * `guestToken` is returned once; only its hash is stored.
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const guestId = readGuestId(request);
  const wantsGuest = Boolean(body && typeof body === 'object' && 'guest' in body && !hasCustomerBearer(request));
  let user: SessionUser | null = null;
  if (!wantsGuest) {
    const auth = await requireUser(request);
    if (auth instanceof NextResponse) return auth;
    user = auth;
  } else {
    // Guest details are for signed-out visitors; a signed-in customer is checked out as themselves
    user = await getCustomerUser(request);
  }
  const log = withRequestLogger(request, { userId: user?.id, guest: !user });
  if (user) {
    const limited = await checkRateLimit(orderCreationRateLimit, `checkout:${user.email}:${getClientIdentifier(request)}`);
    if (limited) return limited;
    const input = body as Record<string, any> | null;
    if (input?.guest && !input.customerInfo) {
      input.customerInfo = { name: input.guest.name, phone: input.guest.phone, email: user.email };
      delete input.guest;
    }
    const parsed = printCheckoutSchema.safeParse(input);
    if (!parsed.success) return badRequest(parsed.error);
    try {
      const result = await createPrintCheckout(user, parsed.data, request.nextUrl.origin, {
        firstOrderDiscount: true,
        receiptOwners: [user.email, ...(guestId ? [guestReceiptOwner(guestId)] : [])],
      });
      log.info({ referenceId: result.referenceId, orderId: result.orderId, total: result.amounts.total, discount: result.discount?.amountPaise }, 'checkout created');
      return NextResponse.json({ success: true, ...result });
    } catch (error) {
      return paymentErrorResponse(error, log, 'Could not start the payment. Please try again.');
    }
  }
  // Guest checkout
  const limited = await checkRateLimit(orderCreationRateLimit, `checkout:guest:${getClientIdentifier(request)}`);
  if (limited) return limited;
  const raw = body as Record<string, unknown>;
  if (raw.paymentMethod === 'cod') {
    return NextResponse.json({ success: false, error: 'Cash on pickup needs sign-in. Sign in, or pay online.', code: 'sign_in_required' }, { status: 401 });
  }
  const parsed = guestCheckoutSchema.safeParse(body);
  if (!parsed.success) return badRequest(parsed.error);
  if (!guestId) {
    return NextResponse.json({ success: false, error: 'Please add your documents again (your upload session ended).' }, { status: 400 });
  }
  const { guest, ...rest } = parsed.data;
  const ownerEmail = guestOwnerEmail(guest.phone, rest.idempotencyKey);
  const stand: SessionUser = { id: '', email: ownerEmail, role: 'guest', name: guest.name };
  try {
    const result = await createPrintCheckout(
      stand,
      { ...rest, customerInfo: { name: guest.name, phone: guest.phone, email: ownerEmail } },
      request.nextUrl.origin,
      { guest, receiptOwners: [guestReceiptOwner(guestId)] }
    );
    // Never log the token
    log.info({ referenceId: result.referenceId, orderId: result.orderId, total: result.amounts.total }, 'guest checkout created');
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return paymentErrorResponse(error, log, 'Could not start the payment. Please try again.');
  }
}
