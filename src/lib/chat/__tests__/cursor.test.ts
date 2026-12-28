import { describe, expect, it } from 'vitest';
import { advanceCursor, compareMessages, cursorFilter, mergeMessages, parseCursor } from '@/lib/chat/cursor';

const id = (n: number) => n.toString(16).padStart(24, '0');
const msg = (n: number, at: string) => ({ _id: id(n), createdAt: at });

describe('chat cursor', () => {
  it('only polls results move the cursor, so a reply older than our sent message is not skipped', () => {
    // Poll 1 saw message 1. Then the shop replied (2, 10:00:05) and we sent (3, 10:00:06).
    let cursor = advanceCursor(null, [msg(1, '2026-01-01T10:00:00.000Z')]);
    let thread = mergeMessages([], [msg(1, '2026-01-01T10:00:00.000Z')]);
    // Our POST response is merged locally without touching the cursor
    thread = mergeMessages(thread, [msg(3, '2026-01-01T10:00:06.000Z')]);
    expect(cursor).toEqual({ at: '2026-01-01T10:00:00.000Z', id: id(1) });
    // The next poll asks for everything after message 1 and so still gets the reply
    const poll = [msg(2, '2026-01-01T10:00:05.000Z'), msg(3, '2026-01-01T10:00:06.000Z')];
    cursor = advanceCursor(cursor, poll);
    thread = mergeMessages(thread, poll);
    expect(thread.map((m) => m._id)).toEqual([id(1), id(2), id(3)]);
    expect(cursor).toEqual({ at: '2026-01-01T10:00:06.000Z', id: id(3) });
  });

  it('never moves the cursor backwards and orders ties by id', () => {
    const c = advanceCursor({ at: '2026-01-01T10:00:06.000Z', id: id(3) }, [msg(2, '2026-01-01T10:00:05.000Z')]);
    expect(c?.id).toBe(id(3));
    const same = '2026-01-01T10:00:00.000Z';
    expect(compareMessages(msg(5, same), msg(4, same))).toBeGreaterThan(0);
    expect(mergeMessages([msg(5, same)], [msg(4, same), msg(5, same)]).map((m) => m._id)).toEqual([id(4), id(5)]);
  });

  it('builds a tie-safe filter and rejects junk cursors', () => {
    expect(parseCursor('nope', null)).toBeNull();
    expect(parseCursor('2026-01-01T10:00:00Z', 'bad')).toEqual({ at: '2026-01-01T10:00:00.000Z', id: '' });
    const f = cursorFilter({ at: '2026-01-01T10:00:00.000Z', id: id(7) }, 'after') as { $or: unknown[] };
    expect(f.$or).toHaveLength(2);
    expect(cursorFilter({ at: '2026-01-01T10:00:00.000Z', id: '' }, 'before')).toEqual({ createdAt: { $lt: new Date('2026-01-01T10:00:00.000Z') } });
  });
});
