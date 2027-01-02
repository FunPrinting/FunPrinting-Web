import 'server-only';
import { after } from 'next/server';
import connectDB from '@/lib/mongodb';
import DynamicTemplate from '@/models/DynamicTemplate';
import { deleteFile, uploadFile } from '@/lib/storage';
import { loadTemplateDocx } from '@/lib/documents/templates';
import { logger } from '@/lib/logger';
import { docxFirstPagePng } from './render';

/**
 * Card preview of a template: page 1 of its Word file (placeholders unfilled), ~600 px
 * wide, watermarked, stored through the storage layer as DynamicTemplate.previewUrl.
 * Run in after() on create and file update. Never throws: on failure it logs and the
 * template simply has no (new) preview.
 */
export async function generateTemplatePreview(templateId: string, opts: { docx?: Buffer } = {}): Promise<string | null> {
  const log = logger.child({ templateId });
  try {
    const docx = opts.docx ?? (await loadTemplateDocx(templateId)).docx;
    const png = await docxFirstPagePng(docx);
    const url = await uploadFile(png, `templates/previews/${templateId}`, 'image/png');
    await connectDB();
    const before = await DynamicTemplate.findOneAndUpdate({ id: templateId }, { $set: { previewUrl: url } }, { projection: { previewUrl: 1 } }).lean<{ previewUrl?: string } | null>();
    if (!before) {
      // Deleted meanwhile
      await deleteFile(url).catch(() => undefined);
      return null;
    }
    if (before.previewUrl && before.previewUrl !== url) {
      await deleteFile(before.previewUrl).catch((err) => log.warn({ err }, 'old template preview not deleted'));
    }
    log.info({ bytes: png.length }, 'template preview saved');
    return url;
  } catch (err) {
    log.warn({ err: err instanceof Error ? err.message : String(err) }, 'template preview failed; the template has no preview');
    return null;
  }
}

/**
 * Schedules generateTemplatePreview after the response. Outside a request (scripts,
 * route tests) there is nothing to attach to, so it is skipped: previews are optional.
 */
export function schedulePreview(templateId: string): void {
  try {
    after(() => generateTemplatePreview(templateId));
  } catch (err) {
    logger.debug({ templateId, err: err instanceof Error ? err.message : String(err) }, 'template preview not scheduled (no request scope)');
  }
}
