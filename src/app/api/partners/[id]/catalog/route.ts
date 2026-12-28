import { NextRequest, NextResponse } from 'next/server';
import connectDB from '@/lib/mongodb';
import Partner from '@/models/Partner';
import { catalogForPartner, type CatalogPartner } from '@/lib/catalog';

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

/**
 * GET /api/partners/[id]/catalog
 * Public: the products an approved shop offers, with "from ₹x" prices (src/lib/catalog.ts).
 * Returns only the shop's id and name besides the products; no other partner fields.
 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    if (!OBJECT_ID_RE.test(id)) {
      return NextResponse.json({ success: false, error: 'Invalid shop id' }, { status: 400 });
    }
    await connectDB();
    const partner = await Partner.findOne({ _id: id, isActive: true })
      .select('businessName servicesOffered pricing supportedPrinters')
      .lean<(CatalogPartner & { _id: unknown; businessName?: string }) | null>();
    if (!partner) {
      return NextResponse.json({ success: false, error: 'Shop not found' }, { status: 404 });
    }
    return NextResponse.json(
      {
        success: true,
        shop: { id: String(partner._id), businessName: partner.businessName ?? '' },
        products: catalogForPartner(partner),
      },
      { headers: { 'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300' } }
    );
  } catch (error) {
    console.error('Error loading shop catalog:', error);
    return NextResponse.json({ success: false, error: 'Failed to load catalog' }, { status: 500 });
  }
}
