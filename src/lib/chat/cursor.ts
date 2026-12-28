/**
 * Message paging for chat threads. Pure (browser and server).
 *
 * A cursor is the (createdAt, _id) of a message. Two messages can share a millisecond,
 * so "newer than the cursor" is createdAt > t OR (createdAt = t AND _id > id).
 *
 * The client keeps one "newer than" cursor: the latest message it has received from a
 * GET (poll). Messages it gets back from its own POST are shown at once but never move
 * the cursor; otherwise replies that arrived between the last poll and the send (and so
 * are older than the sent message) would be skipped.
 */
export interface CursorMessage {
  _id: string;
  createdAt: string | Date;
}
export interface MessageCursor {
  at: string; // ISO time
  id: string;
}
export const INITIAL_PAGE = 50;
export const MAX_PAGE = 200;
const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;
function time(m: CursorMessage): number {
  return new Date(m.createdAt).getTime();
}
/** Ascending order by (createdAt, _id). */
export function compareMessages(a: CursorMessage, b: CursorMessage): number {
  const d = time(a) - time(b);
  if (d !== 0) return d;
  return a._id < b._id ? -1 : a._id > b._id ? 1 : 0;
}
export function cursorOf(m: CursorMessage): MessageCursor {
  return { at: new Date(m.createdAt).toISOString(), id: String(m._id) };
}
/** The cursor after a poll: the latest of the current cursor and the fetched messages. */
export function advanceCursor(current: MessageCursor | null, fetched: CursorMessage[]): MessageCursor | null {
  let best = current;
  for (const m of fetched) {
    const c = cursorOf(m);
    if (!best || compareMessages({ _id: c.id, createdAt: c.at }, { _id: best.id, createdAt: best.at }) > 0) best = c;
  }
  return best;
}
/** Adds messages to a thread: no duplicates, ascending order. */
export function mergeMessages<T extends CursorMessage>(prev: T[], incoming: T[]): T[] {
  if (!incoming.length) return prev;
  const byId = new Map<string, T>();
  for (const m of prev) byId.set(String(m._id), m);
  for (const m of incoming) byId.set(String(m._id), m);
  return [...byId.values()].sort(compareMessages);
}
/** Parses ?after=<iso>&afterId=<id> (or before/beforeId). Invalid input gives null. */
export function parseCursor(at: string | null, id: string | null): MessageCursor | null {
  if (!at) return null;
  const t = new Date(at);
  if (Number.isNaN(t.getTime())) return null;
  return { at: t.toISOString(), id: id && OBJECT_ID_RE.test(id) ? id : '' };
}
/** Mongo filter for messages strictly after (or before) a cursor. */
export function cursorFilter(cursor: MessageCursor, direction: 'after' | 'before'): Record<string, unknown> {
  const t = new Date(cursor.at);
  const op = direction === 'after' ? '$gt' : '$lt';
  if (!cursor.id) return { createdAt: { [op]: t } };
  return { $or: [{ createdAt: { [op]: t } }, { createdAt: t, _id: { [op]: cursor.id } }] };
}
export function clampPage(raw: string | null, fallback = INITIAL_PAGE): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return fallback;
  return Math.min(MAX_PAGE, n);
}
