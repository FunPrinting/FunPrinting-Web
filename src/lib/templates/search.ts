/**
 * Template search: pure functions, no database access (unit tested in __tests__/search.test.ts).
 *
 * The catalogue is a few hundred templates, so the server loads the public list once a
 * minute (src/lib/templates/catalog.ts) and scores every template here in Node.
 *
 * Matching, per query word, against the template's name (highest weight), creator name,
 * field names (placeholders / form labels) and description:
 *   exact word 1 · prefix ("comp" → compiler) 0.75–0.95 · plural/longer query ("compilers") 0.7 ·
 *   one typo for words of 5+ letters ("complier" → compiler, Damerau distance) 0.6 ·
 *   one typo in a prefix ("complie" → compiler) 0.45.
 * Case- and accent-insensitive (é → e); Devanagari and other scripts are kept as they are.
 * Multi-word queries: every word should match somewhere; templates matching fewer words
 * are shown only when none match them all.
 *
 * Rank = text relevance × popularity (uses, rating) × a small recency boost.
 */

export interface SearchDoc {
  id: string;
  name: string;
  description?: string;
  creatorName?: string;
  /** Placeholders and form field labels. */
  fields?: string[];
  /** Documents made from it: purchases plus free uses. */
  uses?: number;
  ratingAvg?: number;
  ratingCount?: number;
  createdAt?: Date | string | number;
}

export interface SearchHit<T extends SearchDoc = SearchDoc> {
  doc: T;
  score: number;
  /** Query words that matched somewhere. */
  matched: number;
}

/** Field weights: the name counts most. */
export const WEIGHTS = { name: 3, creator: 1.5, fields: 1.2, description: 1 } as const;

/** Words ignored in a query unless the query has nothing else (English and common Hinglish). */
const STOP_WORDS = new Set(['a', 'an', 'the', 'of', 'for', 'and', 'to', 'in', 'on', 'with', 'by', 'ka', 'ki', 'ke', 'aur', 'se', 'ko', 'me', 'mein', 'ya']);

/** Lower case, accents removed (Latin combining marks only, so Devanagari vowel signs stay), punctuation → spaces. */
export function normalise(text: string): string {
  return (text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

/** Normalised words. */
export function tokenise(text: string): string[] {
  const n = normalise(text);
  return n ? n.split(' ') : [];
}

/** Query words without stop words (kept when the query is only stop words). */
export function queryTokens(query: string): string[] {
  const all = tokenise(query).slice(0, 10);
  const meaningful = all.filter((t) => !STOP_WORDS.has(t));
  return meaningful.length ? meaningful : all;
}

/** Optimal string alignment distance (Levenshtein plus adjacent transpositions), stopping early above `max`. */
export function editDistance(a: string, b: string, max = 2): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i++) {
    rows.push(new Array(b.length + 1).fill(0));
    rows[i][0] = i;
  }
  for (let j = 0; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, rows[i - 2][j - 2] + 1);
      rows[i][j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
  }
  return rows[a.length][b.length];
}

/** How well one query word matches one document word: 0 (no match) to 1 (same word). */
export function matchWord(q: string, w: string): number {
  if (!q || !w) return 0;
  if (q === w) return 1;
  if (w.startsWith(q)) return q.length >= 2 ? 0.75 + 0.2 * (q.length / w.length) : 0.3;
  // "compilers" → compiler, "templates" → template
  if (w.length >= 4 && q.startsWith(w) && q.length - w.length <= 2) return 0.7;
  if (q.length >= 5) {
    if (editDistance(q, w, 1) <= 1) return 0.6;
    if (w.length > q.length && editDistance(q, w.slice(0, q.length), 1) <= 1) return 0.45;
  }
  return 0;
}

interface Indexed {
  name: string[];
  creator: string[];
  fields: string[];
  description: string[];
  nameNorm: string;
}

const indexCache = new WeakMap<object, Indexed>();

function indexOf(doc: SearchDoc): Indexed {
  let idx = indexCache.get(doc);
  if (!idx) {
    idx = {
      name: tokenise(doc.name),
      creator: tokenise(doc.creatorName ?? ''),
      fields: [...new Set((doc.fields ?? []).flatMap((f) => tokenise(f)))],
      description: [...new Set(tokenise(doc.description ?? ''))],
      nameNorm: normalise(doc.name),
    };
    indexCache.set(doc, idx);
  }
  return idx;
}

const best = (q: string, words: string[]) => words.reduce((m, w) => Math.max(m, matchWord(q, w)), 0);

/** Text relevance of a document for the query words, and how many of them matched. */
export function textScore(doc: SearchDoc, tokens: string[]): { score: number; matched: number } {
  if (!tokens.length) return { score: 0, matched: 0 };
  const idx = indexOf(doc);
  let sum = 0;
  let matched = 0;
  for (const q of tokens) {
    // The first word of the name counts a little more ("Compiler design" for "compiler")
    const nameScore = idx.name.reduce((m, w, i) => Math.max(m, matchWord(q, w) * (i === 0 ? 1.1 : 1)), 0) * WEIGHTS.name;
    const s = Math.max(nameScore, best(q, idx.creator) * WEIGHTS.creator, best(q, idx.fields) * WEIGHTS.fields, best(q, idx.description) * WEIGHTS.description);
    if (s > 0) matched++;
    sum += s;
  }
  if (!matched) return { score: 0, matched: 0 };
  const coverage = matched / tokens.length;
  const phrase = tokens.join(' ');
  const bonus = idx.nameNorm.startsWith(phrase) ? 1 : idx.nameNorm.includes(phrase) ? 0.5 : 0;
  return { score: (sum / tokens.length) * coverage * coverage + bonus, matched };
}

/** 1 for an unused template, about 1.7 at 100 uses; ×0.8–1.2 for the rating (pulled towards 3★ while there are few reviews). */
export function popularity(doc: Pick<SearchDoc, 'uses' | 'ratingAvg' | 'ratingCount'>): number {
  const uses = Math.max(0, doc.uses ?? 0);
  const count = Math.max(0, doc.ratingCount ?? 0);
  const avg = count ? Math.min(5, Math.max(1, doc.ratingAvg ?? 3)) : 3;
  const PRIOR = 5; // reviews' worth of a 3★ prior
  const bayes = (PRIOR * 3 + avg * count) / (PRIOR + count);
  return (1 + 0.15 * Math.log1p(uses)) * (1 + 0.1 * (bayes - 3));
}

/** Up to ×1.1 for a brand-new template, fading over about three months. */
export function recencyBoost(createdAt: SearchDoc['createdAt'], now = Date.now()): number {
  const t = createdAt === undefined ? NaN : new Date(createdAt).getTime();
  if (!Number.isFinite(t)) return 1;
  const days = Math.max(0, (now - t) / 86_400_000);
  return 1 + 0.1 * Math.exp(-days / 90);
}

/**
 * Ranked matches for `query`. Templates matching every query word come first; when none
 * do, templates matching some of them are returned (ranked by how many matched).
 */
export function searchTemplates<T extends SearchDoc>(docs: T[], query: string, now = Date.now()): SearchHit<T>[] {
  const tokens = queryTokens(query);
  if (!tokens.length) return [];
  const hits: SearchHit<T>[] = [];
  for (const doc of docs) {
    const { score, matched } = textScore(doc, tokens);
    if (matched) hits.push({ doc, matched, score: score * popularity(doc) * recencyBoost(doc.createdAt, now) });
  }
  const full = hits.filter((h) => h.matched === tokens.length);
  const out = full.length ? full : hits;
  return out.sort((a, b) => b.matched - a.matched || b.score - a.score || a.doc.name.localeCompare(b.doc.name));
}

/** Character ranges [start, end) of `name` to show in bold for `query`. */
export function highlightRanges(name: string, query: string): Array<[number, number]> {
  const tokens = queryTokens(query);
  if (!tokens.length) return [];
  const ranges: Array<[number, number]> = [];
  for (const m of name.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    const word = m[0];
    const start = m.index ?? 0;
    const norm = normalise(word);
    let len = 0;
    for (const q of tokens) {
      if (norm === q || (q.startsWith(norm) && matchWord(q, norm) > 0)) len = word.length;
      else if (norm.startsWith(q)) {
        // Length in the original word covering the matched prefix (accents may change lengths)
        let j = 1;
        while (j < word.length && normalise(word.slice(0, j)).length < q.length) j++;
        len = Math.max(len, j);
      } else if (matchWord(q, norm) > 0) len = word.length;
    }
    if (len) ranges.push([start, start + len]);
  }
  return ranges;
}

/** Splits `name` into plain and bold parts for the suggestions list. */
export function highlightParts(name: string, ranges: Array<[number, number]>): Array<{ text: string; bold: boolean }> {
  const parts: Array<{ text: string; bold: boolean }> = [];
  let at = 0;
  for (const [s, e] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (s < at) continue;
    if (s > at) parts.push({ text: name.slice(at, s), bold: false });
    parts.push({ text: name.slice(s, e), bold: true });
    at = e;
  }
  if (at < name.length) parts.push({ text: name.slice(at), bold: false });
  return parts;
}

function trigrams(s: string): Set<string> {
  const p = `  ${s} `;
  const out = new Set<string>();
  for (let i = 0; i < p.length - 2; i++) out.add(p.slice(i, i + 3));
  return out;
}

/** 0–1 likeness of two strings by shared letter triples. */
export function similarity(a: string, b: string): number {
  const x = trigrams(normalise(a));
  const y = trigrams(normalise(b));
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const t of x) if (y.has(t)) shared++;
  return shared / (x.size + y.size - shared);
}

/**
 * Closest template names for a query with no results ("Did you mean …?"): by letter-triple
 * likeness of the whole query, or of each query word to its closest name word (2 typos allowed).
 */
export function closestNames<T extends SearchDoc>(docs: T[], query: string, limit = 3): T[] {
  const tokens = queryTokens(query);
  if (!tokens.length) return [];
  const scored = docs.map((doc) => {
    const words = indexOf(doc).name;
    const perWord =
      tokens.reduce((sum, q) => {
        const bestWord = words.reduce((m, w) => {
          const d = editDistance(q, w.slice(0, Math.max(q.length, Math.min(w.length, q.length + 2))), 2);
          return Math.max(m, d <= 2 && q.length >= 3 ? 1 - d / Math.max(q.length, 3) : 0);
        }, 0);
        return sum + bestWord;
      }, 0) / tokens.length;
    return { doc, s: Math.max(similarity(query, doc.name), perWord * 0.8) };
  });
  return scored
    .filter((x) => x.s >= 0.3)
    .sort((a, b) => b.s * popularity(b.doc) - a.s * popularity(a.doc))
    .slice(0, limit)
    .map((x) => x.doc);
}
