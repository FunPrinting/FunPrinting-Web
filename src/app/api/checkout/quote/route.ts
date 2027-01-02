import { NextRequest, NextResponse } from 'next/server';
import { getCustomerUser } from '@/lib/authz';
import { checkRateLimit, getClientIdentifier, statusRateLimit } from '@/lib/ratelimit';
import { withProcessingFee } from '@/lib/payments/money';
import { discountedTotals, firstOrderDiscount } from '@/lib/payments/discount';
import { firstOrderEligibility, INELIGIBLE_TEXT } from '@/lib/payments/firstOrder';
export const runtime = 'nodejs';
/**
 * GET /api/checkout/quote?printing=<paise>&delivery=<paise>&deliveryByShop=0|1&paymentMethod=online|cod
 *
 * What the current cart costs paid as a guest and signed in, so step 4 shows real
 * amounts before sign-in. Informational only: POST /api/checkout prices the order again
 * from server data and decides the discount itself.
 *
 * { guest: { subtotal, fee, total }, signedIn: { subtotal, fee, total, discountPaise, percent,
 *   capped, eligible: true | false | 'if_new', reason? }, signedInUser: boolean } (paise)
 */
function paise(v: string | null): number | null {
  if (v === null || !/^\d{1,9}$/.test(v)) return null;
  return Number(v);
}
export async function GET(request: NextRequest) {
  const limited = await checkRateLimit(statusRateLimit, `checkout-quote:${getClientIdentifier(request)}`);
  if (limited) return limited;
  const q = request.nextUrl.searchParams;
  const printing = paise(q.get('printing'));
  const delivery = paise(q.get('delivery') ?? '0');
  if (printing === null || delivery === null) {
    return NextResponse.json({ success: false, error: 'printing and delivery must be amounts in paise' }, { status: 400 });
  }
  const subtotal = printing + delivery;
  const cod = q.get('paymentMethod') === 'cod';
  const guest = withProcessingFee(subtotal);
  const offer = firstOrderDiscount({ subtotal, delivery, deliveryByShop: q.get('deliveryByShop') === '1' });
  const user = await getCustomerUser(request);
  let eligible: boolean | 'if_new' = 'if_new';
  let reason: string | undefined;
  if (cod) {
    eligible = false;
    reason = INELIGIBLE_TEXT.cod;
  } else if (user) {
    const e = await firstOrderEligibility(user);
    eligible = e.eligible;
    if (!e.eligible) reason = INELIGIBLE_TEXT[e.reason];
  }
  const discountPaise = eligible === false ? 0 : offer.amountPaise;
  const signed = discountedTotals(subtotal, discountPaise);
  return NextResponse.json(
    {
      success: true,
      guest: { subtotal: guest.subtotal, fee: guest.fee, total: guest.total },
      signedIn: {
        subtotal: signed.subtotal,
        fee: signed.fee,
        total: signed.total,
        discountPaise,
        percent: offer.percent,
        capped: offer.capped,
        eligible,
        ...(reason ? { reason } : {}),
      },
      signedInUser: Boolean(user),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
