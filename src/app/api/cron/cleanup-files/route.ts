import { NextRequest, NextResponse } from 'next/server';
import { requireCronSecret } from '@/lib/cronAuth';
import connectDB from '@/lib/mongodb';
import GeneratedFile, { type IGeneratedFile } from '@/models/GeneratedFile';
import Order from '@/models/Order';
import { deleteFile } from '@/lib/storage';
import { logger } from '@/lib/logger';

export const runtime = 'nodejs';
export const maxDuration = 300;

/** Records handled per batch, and batches per run (the function has 300 s). */
const BATCH = 200;
const MAX_BATCHES = 10;
/** A file still used by an open print order is looked at again a day later. */
const POSTPONE_MS = 24 * 60 * 60 * 1000;
/** Order statuses after which the files are no longer needed (Order.status enum). */
const FINAL_ORDER_STATUSES = ['delivered', 'completed', 'cancelled', 'refunded'];

/**
 * GET /api/cron/cleanup-files: deletes files made from customers' details
 * (filled template documents, converter inputs) once their `deleteAfter` has
 * passed, for every storage provider. Only files recorded in GeneratedFile are
 * touched; template source files and order uploads never are.
 *
 * Daily via Vercel Cron (vercel.json, `Authorization: Bearer $CRON_SECRET`).
 */
export async function GET(request: NextRequest) {
  const cronAuth = requireCronSecret(request);
  if (cronAuth) return cronAuth;
  const log = logger.child({ cron: 'cleanup-files' });
  try {
    await connectDB();
    const now = new Date();
    let deleted = 0;
    let postponed = 0;
    let failed = 0;
    const failedIds: IGeneratedFile['_id'][] = [];
    for (let i = 0; i < MAX_BATCHES; i++) {
      const due = await GeneratedFile.find({ deleteAfter: { $lt: now }, _id: { $nin: failedIds } })
        .sort({ deleteAfter: 1 })
        .limit(BATCH)
        .lean<IGeneratedFile[]>();
      if (!due.length) break;
      const urls = due.map((f) => f.url);
      const open = await Order.find({
        status: { $nin: FINAL_ORDER_STATUSES },
        $or: [{ fileURL: { $in: urls } }, { fileURLs: { $in: urls } }, { printURLs: { $in: urls } }],
      })
        .select('fileURL fileURLs printURLs')
        .lean<Array<{ fileURL?: string; fileURLs?: string[]; printURLs?: (string | null)[] }>>();
      const inUse = new Set(open.flatMap((o) => [o.fileURL, ...(o.fileURLs ?? []), ...(o.printURLs ?? [])]).filter(Boolean) as string[]);
      const keep = due.filter((f) => inUse.has(f.url)).map((f) => f._id);
      if (keep.length) {
        await GeneratedFile.updateMany({ _id: { $in: keep } }, { $set: { deleteAfter: new Date(now.getTime() + POSTPONE_MS) } });
        postponed += keep.length;
      }
      for (const f of due) {
        if (inUse.has(f.url)) continue;
        try {
          await deleteFile(f.storageId, f.provider);
          await GeneratedFile.deleteOne({ _id: f._id });
          deleted++;
        } catch (err) {
          // Kept for the next run
          failed++;
          failedIds.push(f._id);
          log.warn({ err: err instanceof Error ? err.message : err, fileId: String(f._id), provider: f.provider }, 'could not delete generated file');
        }
      }
      if (due.length < BATCH) break;
    }
    log.info({ deleted, postponed, failed }, 'generated files cleaned up');
    return NextResponse.json({ success: true, deleted, postponed, failed });
  } catch (error) {
    log.error({ err: error }, 'generated file cleanup failed');
    return NextResponse.json({ success: false, error: 'Cleanup failed' }, { status: 500 });
  }
}
