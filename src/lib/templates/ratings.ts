/**
 * Rating aggregates kept on DynamicTemplate (ratingSum, ratingCount, ratingAvg). Pure
 * functions; the update is one atomic pipeline update on the template document.
 * Hidden reviews (reported, pending an admin) don't count.
 */

export interface RatingState {
  rating: number;
  /** Counts in the aggregate (not hidden). */
  counted: boolean;
}

export interface RatingDelta {
  sum: number;
  count: number;
}

/** Change to (sum, count) when a review goes from `before` to `after` (undefined: no review). */
export function ratingDelta(before: RatingState | null | undefined, after: RatingState | null | undefined): RatingDelta {
  const b = before?.counted ? { sum: before.rating, count: 1 } : { sum: 0, count: 0 };
  const a = after?.counted ? { sum: after.rating, count: 1 } : { sum: 0, count: 0 };
  return { sum: a.sum - b.sum, count: a.count - b.count };
}

/** Average to one decimal place (0 when there are no ratings). */
export function averageOf(sum: number, count: number): number {
  return count > 0 ? Math.round((sum / count) * 10) / 10 : 0;
}

/** (sum, count, avg) after applying `delta`; never below zero. */
export function applyDelta(agg: { sum?: number; count?: number }, delta: RatingDelta): { sum: number; count: number; avg: number } {
  const count = Math.max(0, (agg.count ?? 0) + delta.count);
  const sum = count ? Math.max(0, (agg.sum ?? 0) + delta.sum) : 0;
  return { sum, count, avg: averageOf(sum, count) };
}

/** MongoDB update pipeline doing applyDelta atomically on the template document. */
export function ratingUpdatePipeline(delta: RatingDelta) {
  const count = { $max: [0, { $add: [{ $ifNull: ['$ratingCount', 0] }, delta.count] }] };
  return [
    { $set: { ratingCount: count, ratingSum: { $max: [0, { $add: [{ $ifNull: ['$ratingSum', 0] }, delta.sum] }] } } },
    { $set: { ratingSum: { $cond: [{ $gt: ['$ratingCount', 0] }, '$ratingSum', 0] } } },
    { $set: { ratingAvg: { $cond: [{ $gt: ['$ratingCount', 0] }, { $round: [{ $divide: ['$ratingSum', '$ratingCount'] }, 2] }, 0] } } },
  ];
}

/** Counts of 5★ … 1★ and their share of all ratings (for the bars). */
export function distribution(counts: Partial<Record<1 | 2 | 3 | 4 | 5, number>>): Array<{ stars: number; count: number; share: number }> {
  const total = [1, 2, 3, 4, 5].reduce((s, k) => s + (counts[k as 1] ?? 0), 0);
  return [5, 4, 3, 2, 1].map((stars) => {
    const count = counts[stars as 1] ?? 0;
    return { stars, count, share: total ? count / total : 0 };
  });
}

/** "Riya Sharma" → "Riya S." (reviews show a first name and initial). */
export function reviewerName(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Fun Printing user';
  const first = parts[0].slice(0, 40);
  return parts.length > 1 ? `${first} ${parts[parts.length - 1][0].toUpperCase()}.` : first;
}

/** Plain text: HTML tags and control characters removed, whitespace tidied. */
export function plainText(text: string): string {
  return text
    .replace(/<[^>]*>?/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
