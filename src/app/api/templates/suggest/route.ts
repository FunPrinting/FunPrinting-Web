import { NextRequest, NextResponse } from 'next/server';
import { getCustomerUser } from '@/lib/authz';
import { loadViewer, visibleCatalog } from '@/lib/templates/catalog';
import { highlightRanges, searchTemplates } from '@/lib/templates/search';

/**
 * GET /api/templates/suggest?q= : up to 8 template names for the search box as you type.
 * → { success, suggestions: [{ id, name, highlight: [[start, end], …] }] }
 * `highlight` are the character ranges of `name` that matched (shown in bold).
 */
export async function GET(request: NextRequest) {
  try {
    const q = (request.nextUrl.searchParams.get('q') ?? '').slice(0, 100).trim();
    if (!q) return NextResponse.json({ success: true, suggestions: [] });
    const viewer = await loadViewer(await getCustomerUser(request));
    const hits = searchTemplates(await visibleCatalog(viewer), q).slice(0, 8);
    return NextResponse.json(
      { success: true, suggestions: hits.map((h) => ({ id: h.doc.id, name: h.doc.name, highlight: highlightRanges(h.doc.name, q) })) },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (error) {
    console.error('Error suggesting templates:', error);
    return NextResponse.json({ success: false, suggestions: [] }, { status: 500 });
  }
}
