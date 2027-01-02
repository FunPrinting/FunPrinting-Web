import { NextRequest, NextResponse } from 'next/server';
import { getCustomerUser } from '@/lib/authz';
import { inView, loadViewer, purchaseRanks, summarise, visibleCatalog, type View } from '@/lib/templates/catalog';
import { closestNames, searchTemplates } from '@/lib/templates/search';

const VIEWS: View[] = ['all', 'favourites', 'mine'];

/**
 * GET /api/templates/search?q=&limit=&cursor=&view=all|favourites|mine
 * Templates matching `q` (public plus the caller's own), best first, with the same fields
 * as GET /api/templates. `cursor` is the `nextCursor` of the previous page.
 * → { success, query, templates, total, nextCursor: string | null, didYouMean: [{ id, name }] }
 * `didYouMean` (closest names) is filled only when nothing matched.
 */
export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const q = (params.get('q') ?? '').slice(0, 100).trim();
    const limit = Math.min(50, Math.max(1, Number.parseInt(params.get('limit') ?? '', 10) || 24));
    const offset = Math.max(0, Number.parseInt(params.get('cursor') ?? '', 10) || 0);
    const view = VIEWS.includes(params.get('view') as View) ? (params.get('view') as View) : 'all';
    if (!q) return NextResponse.json({ success: false, error: 'Type something to search for.' }, { status: 400 });
    const viewer = await loadViewer(await getCustomerUser(request));
    const entries = await visibleCatalog(viewer);
    const scoped = entries.filter((e) => inView(e, viewer, view));
    const hits = searchTemplates(scoped, q);
    const ranks = purchaseRanks(entries);
    const page = hits.slice(offset, offset + limit);
    return NextResponse.json(
      {
        success: true,
        query: q,
        templates: page.map((h) => summarise(h.doc, viewer, ranks)),
        total: hits.length,
        nextCursor: offset + limit < hits.length ? String(offset + limit) : null,
        didYouMean: hits.length ? [] : closestNames(scoped, q).map((e) => ({ id: e.id, name: e.name })),
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (error) {
    console.error('Error searching templates:', error);
    return NextResponse.json({ success: false, error: 'Search is not working right now. Please try again.' }, { status: 500 });
  }
}
