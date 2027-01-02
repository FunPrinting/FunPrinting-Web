/** Recent template searches, kept in localStorage on this device (newest first, at most 10). */
export const RECENT_KEY = 'fp:template-searches';
export const MAX_RECENT = 10;

/** `list` with `query` moved to the front (case-insensitive duplicates removed), at most 10. */
export function addRecent(list: string[], query: string): string[] {
  const q = query.trim().slice(0, 100);
  if (!q) return list;
  return [q, ...list.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, MAX_RECENT);
}

export function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

export function writeRecent(list: string[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
  } catch {
    /* private mode or storage full: recent searches are optional */
  }
}
