import 'server-only';
import connectDB from '@/lib/mongodb';
import GeneratedFile, { type IGeneratedFile } from '@/models/GeneratedFile';
import { deleteFile, resolveStorageProviderName, uploadFile } from '@/lib/storage';
import { logger } from '@/lib/logger';

/** Filled documents are kept a day: long enough to put them in a print order. */
export const FILLED_TTL_MS = 24 * 60 * 60 * 1000;
/** Converter inputs are deleted right after the conversion; this is the fallback. */
export const CONVERSION_INPUT_TTL_MS = 60 * 60 * 1000;

const TTL: Record<IGeneratedFile['kind'], number> = { filled: FILLED_TTL_MS, conversion_input: CONVERSION_INPUT_TTL_MS };

/**
 * Uploads a file made from a customer's details and records it for automatic
 * deletion. If the record can't be saved, the upload is deleted again and the
 * error is thrown, so no personal file is left in storage without an expiry.
 */
export async function uploadGeneratedFile(
  buffer: Buffer,
  folder: string,
  mimetype: string,
  opts: { kind: IGeneratedFile['kind']; userId?: string }
): Promise<string> {
  const provider = resolveStorageProviderName();
  const url = await uploadFile(buffer, folder, mimetype);
  try {
    await connectDB();
    await GeneratedFile.create({
      url,
      storageId: url,
      provider,
      folder,
      kind: opts.kind,
      userId: opts.userId,
      deleteAfter: new Date(Date.now() + TTL[opts.kind]),
    });
  } catch (error) {
    await deleteFile(url, provider).catch((err) => logger.error({ err, folder }, 'could not delete an unrecorded generated file'));
    throw error;
  }
  return url;
}

/** Deletes a recorded file now (best effort) and drops its record. Never throws. */
export async function deleteGeneratedFile(url: string): Promise<boolean> {
  try {
    await connectDB();
    const rec = await GeneratedFile.findOne({ url }).lean<IGeneratedFile | null>();
    await deleteFile(rec?.storageId ?? url, rec?.provider);
    if (rec) await GeneratedFile.deleteOne({ _id: rec._id });
    return true;
  } catch (err) {
    // The record stays, so the cleanup cron retries
    logger.warn({ err: err instanceof Error ? err.message : err }, 'could not delete generated file now; cleanup will retry');
    return false;
  }
}
