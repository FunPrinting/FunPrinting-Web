import { NextRequest, NextResponse } from 'next/server';
import { getCustomerUser } from '@/lib/authz';
import { loadViewer, purchaseRanks, summarise, visibleCatalog } from '@/lib/templates/catalog';
/**
 * GET /api/templates: templates the visitor can use, for the browse page.
 * Public templates, plus the signed-in user's own. Sends only what a card needs: no
 * Word file URLs, form schemas or creator emails.
 */
export async function GET(request: NextRequest) {
  try {
    const session = await getCustomerUser(request); // web session or customer app token
    const viewer = await loadViewer(session);
    const entries = await visibleCatalog(viewer, { fresh: true });
    const ranks = purchaseRanks(entries);
    return NextResponse.json({ success: true, templates: entries.map((e) => summarise(e, viewer, ranks)) });
  } catch (error) {
    console.error('Error fetching templates:', error);
    return NextResponse.json({ success: false, error: 'Failed to fetch templates' }, { status: 500 });
  }
}
