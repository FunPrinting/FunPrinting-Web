import 'server-only';
import connectDB from '@/lib/mongodb';
import { isTemplateCreator } from '@/lib/templateAuth';
import DynamicTemplate from '@/models/DynamicTemplate';
import User from '@/models/User';
import type { SearchDoc } from './search';
import { usageCounts } from './uses';

/**
 * Templates for the browse page and search, with what a card needs (no Word file URLs,
 * form schemas or creator emails are sent to the browser).
 *
 * Search scores every template in Node (src/lib/templates/search.ts). The public list is
 * loaded at most once a minute per server instance. That is fine for a few hundred to a
 * few thousand templates (about 1 ms per 1,000 per query). Switch to Atlas Search (a
 * `$search` index on name^3, createdByName, placeholders, description with fuzzy
 * maxEdits 1 and autocomplete on name) when there are more than about 5,000 public
 * templates, or when the one-minute delay for new templates in search becomes a problem.
 */

export interface TemplateSummaryOut {
  id: string;
  name: string;
  description: string;
  isPublic: boolean;
  isPaid: boolean;
  price: number;
  createdByType?: string;
  createdByName?: string;
  createdAt?: Date;
  isMine: boolean;
  purchaseCount: number;
  rank: number | null;
  isFavorite: boolean;
  ratingAvg: number;
  ratingCount: number;
  /** Legacy, still sent for older app versions. */
  category?: string;
}

interface RawTemplate {
  id: string;
  name: string;
  description?: string;
  category?: string;
  isPublic?: boolean;
  isPaid?: boolean;
  price?: number;
  createdByType?: string;
  createdByName?: string;
  createdBy?: string;
  createdByUserId?: unknown;
  createdByEmail?: string;
  createdAt?: Date;
  placeholders?: string[];
  formSchema?: Array<{ key?: string; label?: string }>;
  ratingAvg?: number;
  ratingCount?: number;
}

/** A template ready for search (SearchDoc) with its card fields. Owner fields stay on the server. */
export interface CatalogEntry extends SearchDoc {
  raw: RawTemplate;
  purchases: number;
}

const FIELDS = 'id name description category isPublic isPaid price createdByType createdByName createdBy createdByUserId createdByEmail createdAt placeholders formSchema.key formSchema.label ratingAvg ratingCount';

function toEntry(t: RawTemplate, purchases: Map<string, number>, uses: Map<string, number>): CatalogEntry {
  const fieldNames = [...(t.placeholders ?? []), ...(t.formSchema ?? []).flatMap((f) => [f?.label, f?.key]).filter((x): x is string => typeof x === 'string')];
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    creatorName: t.createdByType === 'admin' ? 'Fun Printing' : t.createdByName,
    fields: [...new Set(fieldNames)],
    uses: (purchases.get(t.id) ?? 0) + (uses.get(t.id) ?? 0),
    ratingAvg: t.ratingAvg ?? 0,
    ratingCount: t.ratingCount ?? 0,
    createdAt: t.createdAt,
    purchases: purchases.get(t.id) ?? 0,
    raw: t,
  };
}

const TTL_MS = 60_000;
let cache: { at: number; entries: Promise<CatalogEntry[]> } | null = null;

async function loadPublic(): Promise<CatalogEntry[]> {
  await connectDB();
  const [templates, counts] = await Promise.all([
    DynamicTemplate.find({ isPublic: true }).select(FIELDS).sort({ createdAt: -1 }).lean<RawTemplate[]>(),
    usageCounts(),
  ]);
  return templates.map((t) => toEntry(t, counts.purchases, counts.uses));
}

/** Public templates; cached for a minute unless `fresh`. */
export async function publicCatalog({ fresh = false } = {}): Promise<CatalogEntry[]> {
  if (fresh || !cache || Date.now() - cache.at > TTL_MS) {
    const entries = loadPublic();
    cache = { at: Date.now(), entries };
    // A failed load is not cached
    entries.catch(() => {
      if (cache?.entries === entries) cache = null;
    });
  }
  return cache.entries;
}

/** Forgets the cached list (tests, or after a change that should show at once). */
export function invalidateCatalog(): void {
  cache = null;
}

export interface Viewer {
  id: string;
  email: string;
  favourites: Set<string>;
}

/** The signed-in user's id, email and favourites, or null. */
export async function loadViewer(session: { email?: string | null } | null): Promise<Viewer | null> {
  if (!session?.email) return null;
  await connectDB();
  const me = await User.findOne({ email: session.email.toLowerCase() }).select('email favoriteTemplateIds').lean<{ _id: unknown; email: string; favoriteTemplateIds?: string[] } | null>();
  return me ? { id: String(me._id), email: me.email.toLowerCase(), favourites: new Set(me.favoriteTemplateIds ?? []) } : null;
}

/**
 * Everything the viewer may see: public templates plus their own (public or private, always
 * read fresh so a creator sees their new template at once). Newest first.
 */
export async function visibleCatalog(viewer: Viewer | null, opts: { fresh?: boolean } = {}): Promise<CatalogEntry[]> {
  const pub = await publicCatalog(opts);
  if (!viewer) return pub;
  const own = await DynamicTemplate.find({ $or: [{ createdByUserId: viewer.id }, { createdByEmail: viewer.email }] })
    .select(FIELDS)
    .lean<RawTemplate[]>();
  if (!own.length) return pub;
  const byId = new Map(pub.map((e) => [e.id, e]));
  const counts = own.some((t) => !byId.has(t.id)) ? await usageCounts() : null;
  for (const t of own) {
    const cached = byId.get(t.id);
    byId.set(t.id, cached ? { ...cached, raw: { ...cached.raw, ...t } } : toEntry(t, counts?.purchases ?? new Map(), counts?.uses ?? new Map()));
  }
  return [...byId.values()].sort((a, b) => new Date(b.raw.createdAt ?? 0).getTime() - new Date(a.raw.createdAt ?? 0).getTime());
}

/** Top 3 by purchases → rank 1–3 ("Most used" medals). */
export function purchaseRanks(entries: CatalogEntry[]): Map<string, number> {
  const top = entries.filter((e) => e.purchases > 0).sort((a, b) => b.purchases - a.purchases).slice(0, 3);
  return new Map(top.map((e, i) => [e.id, i + 1]));
}

export function isMine(entry: CatalogEntry, viewer: Viewer | null): boolean {
  return Boolean(viewer && isTemplateCreator(entry.raw, viewer));
}

/** What a card needs. */
export function summarise(entry: CatalogEntry, viewer: Viewer | null, ranks: Map<string, number>): TemplateSummaryOut {
  const t = entry.raw;
  return {
    id: t.id,
    name: t.name,
    description: t.description ?? '',
    category: t.category,
    isPublic: Boolean(t.isPublic),
    isPaid: Boolean(t.isPaid),
    price: t.price || 0,
    createdByType: t.createdByType,
    createdByName: t.createdByName,
    createdAt: t.createdAt,
    isMine: isMine(entry, viewer),
    purchaseCount: entry.purchases,
    rank: ranks.get(t.id) ?? null,
    isFavorite: Boolean(viewer?.favourites.has(t.id)),
    ratingAvg: Math.round((t.ratingAvg ?? 0) * 10) / 10,
    ratingCount: t.ratingCount ?? 0,
  };
}

export type View = 'all' | 'favourites' | 'mine';

export function inView(entry: CatalogEntry, viewer: Viewer | null, view: View): boolean {
  if (view === 'favourites') return Boolean(viewer?.favourites.has(entry.id));
  if (view === 'mine') return isMine(entry, viewer);
  return true;
}
