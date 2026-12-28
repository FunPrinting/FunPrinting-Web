import { NextRequest, NextResponse } from 'next/server';
import { withRequestLogger } from '@/lib/logger';
import { catalogForShop } from '@/lib/catalog';
import { shopUrl } from '@/lib/shops/links';
import { buildShopPoster, type PosterSize } from '@/lib/shops/poster';
import { notFound, ownedShop, shopOwner } from '@/lib/shops/http';

export const runtime = 'nodejs';

/**
 * GET /api/partner/shops/[id]/poster?size=a4|a5 → application/pdf
 * The shop's printable QR poster. Only the partner that owns the shop can download it.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const owner = await shopOwner(request);
  if (owner instanceof NextResponse) return owner;
  const { id } = await params;
  const shop = await ownedShop(owner.partnerId, id);
  if (!shop) return notFound();
  const size: PosterSize = request.nextUrl.searchParams.get('size') === 'a5' ? 'a5' : 'a4';
  try {
    const pdf = await buildShopPoster({
      url: shopUrl(shop.code),
      code: shop.code,
      shopName: shop.name,
      businessName: (owner.partner as { businessName?: string }).businessName,
      services: catalogForShop(owner.partner, shop).map((p) => p.label),
      size,
    });
    const file = `funprinting-${shop.code}-${size}.pdf`;
    return new NextResponse(Buffer.from(pdf), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${file}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    withRequestLogger(request, { partnerId: owner.partnerId }).error({ err: error, shopId: id }, 'poster failed');
    return NextResponse.json({ success: false, error: 'Could not make the poster' }, { status: 500 });
  }
}
