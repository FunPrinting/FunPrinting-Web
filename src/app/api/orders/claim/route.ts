import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireUser } from '@/lib/authz';
import { withRequestLogger } from '@/lib/logger';
import { checkRateLimit, getClientIdentifier, statusRateLimit } from '@/lib/ratelimit';
import { claimGuestOrdersByToken, linkGuestOrdersByEmail } from '@/lib/guest/claim';
export const runtime = 'nodejs';
const bodySchema = z.object({
  tokens: z
    .array(z.object({ id: z.string().trim().min(1).max(40), token: z.string().trim().min(20).max(100) }))
    .max(20)
    .default([]),
});
/**
 * POST /api/orders/claim { tokens: [{ id, token }] } — after sign-in: attaches the guest
 * orders this browser kept (fp.guestOrders) and those placed with the account's verified
 * email. Returns { claimed: orderIds }. Idempotent.
 */
export async function POST(request: NextRequest) {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  const limited = await checkRateLimit(statusRateLimit, `orders-claim:${user.email}:${getClientIdentifier(request)}`);
  if (limited) return limited;
  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ success: false, error: 'Invalid request' }, { status: 400 });
  const log = withRequestLogger(request, { userId: user.id });
  try {
    const byToken = user.id ? await claimGuestOrdersByToken({ id: user.id, email: user.email }, parsed.data.tokens) : [];
    const byEmail = user.id ? await linkGuestOrdersByEmail(user.id) : [];
    const claimed = Array.from(new Set([...byToken, ...byEmail]));
    if (claimed.length) log.info({ count: claimed.length }, 'guest orders claimed');
    return NextResponse.json({ success: true, claimed });
  } catch (error) {
    log.error({ err: error }, 'guest order claim failed');
    return NextResponse.json({ success: false, error: 'Could not link your orders. Please try again.' }, { status: 500 });
  }
}
