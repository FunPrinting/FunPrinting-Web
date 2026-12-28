import { NextRequest, NextResponse } from 'next/server';
import { withRequestLogger } from '@/lib/logger';
import { createShopWithCode } from '@/models/Shop';
import { shopServicesViolations } from '@/lib/catalog';
import { getShopsForPartner, partnerShopView } from '@/lib/shops/service';
import { badRequest, shopOwner } from '@/lib/shops/http';
import { createShopSchema, firstIssue } from '@/lib/shops/validation';

export const runtime = 'nodejs';

/**
 * GET /api/partner/shops: the caller's shops, active and deactivated, oldest first.
 * A partner without shops gets shop 1, made from the partner profile.
 */
export async function GET(request: NextRequest) {
  const owner = await shopOwner(request);
  if (owner instanceof NextResponse) return owner;
  try {
    const shops = await getShopsForPartner(owner.partnerId, { partner: owner.partner, includeInactive: true });
    return NextResponse.json({ success: true, shops: shops.map((s) => partnerShopView(s, owner.partner)) });
  } catch (error) {
    withRequestLogger(request, { partnerId: owner.partnerId }).error({ err: error }, 'listing shops failed');
    return NextResponse.json({ success: false, error: 'Could not load shops' }, { status: 500 });
  }
}

/** POST /api/partner/shops { name, address?, location?, phone?, openHours?, services? }: adds a shop. */
export async function POST(request: NextRequest) {
  const owner = await shopOwner(request);
  if (owner instanceof NextResponse) return owner;
  const parsed = createShopSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(firstIssue(parsed.error));
  const { services, location, phone, openHours, ...rest } = parsed.data;
  const violations = shopServicesViolations(owner.partner, services);
  if (violations.length) return badRequest(violations[0]);
  try {
    // Make sure shop 1 exists first, so a new shop never becomes "shop 1" by accident
    await getShopsForPartner(owner.partnerId, { partner: owner.partner, includeInactive: true });
    const shop = await createShopWithCode({
      ...rest,
      partnerId: owner.partnerId,
      ...(location ? { location } : {}),
      ...(phone ? { phone } : {}),
      ...(openHours ? { openHours } : {}),
      ...(services ? { services } : {}),
      isActive: true,
    });
    return NextResponse.json({ success: true, shop: partnerShopView(shop, owner.partner) }, { status: 201 });
  } catch (error) {
    withRequestLogger(request, { partnerId: owner.partnerId }).error({ err: error }, 'creating shop failed');
    return NextResponse.json({ success: false, error: 'Could not create the shop' }, { status: 500 });
  }
}
