import 'server-only';
import { after } from 'next/server';
import { logger } from '@/lib/logger';

/**
 * Runs push work without delaying the response: inside a request it is scheduled with
 * Next's after() (kept alive until it finishes on serverless); outside a request
 * (scripts, tests) it just runs. Never throws into the caller.
 */
const pending = new Set<Promise<void>>();

export function runInBackground(what: string, task: () => Promise<unknown>): void {
  const run = (): Promise<void> => {
    const p: Promise<void> = Promise.resolve()
      .then(task)
      .then(() => undefined)
      .catch((err) => logger.warn({ err, what }, 'background push task failed'))
      .finally(() => pending.delete(p));
    pending.add(p);
    return p;
  };
  try {
    after(run);
  } catch {
    void run();
  }
}

/** Test helper: waits for every background task started so far (and those they start). */
export async function settleBackground(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}
