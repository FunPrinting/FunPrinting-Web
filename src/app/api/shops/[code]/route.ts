import { NextRequest, NextResponse } from 'next/server';
import { withRequestLogger } from '@/lib/logger';
import { getPublicShop } from '@/lib/shops/public';

export const runtime = 'nodejs';

const CACHE = 'public, s-maxage=60, stale-while-revalidate=300';

/**
 * GET /api/shops/[code]: a shop opened from its QR link, with what it offers.
 * → { success, shop: { id, code, name, address, location, openHours, partnerId, businessName }, products }
 * 404 for unknown or deactivated shops. Public; cached by the CDN for 60 s.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  try {
    const found = await getPublicShop(code);
    if (!found) {
      return NextResponse.json(
        { success: false, error: 'We could not find this shop. Check the code on the poster, or choose a shop near you.' },
        { status: 404, headers: { 'Cache-Control': CACHE } }
      );
    }
    return NextResponse.json({ success: true, ...found }, { headers: { 'Cache-Control': CACHE } });
  } catch (error) {
    withRequestLogger(request).error({ err: error, code }, 'loading shop failed');
    return NextResponse.json({ success: false, error: 'Could not load the shop' }, { status: 500 });
  }
}
