import 'server-only';
import { drawWatermark } from './watermark';

/**
 * Page 1 of a PDF as a watermarked PNG, rendered on the server with pdf.js and
 * @napi-rs/canvas (prebuilt binaries for Linux x64/arm64, so it runs on Vercel and in Docker).
 */
export const PREVIEW_WIDTH = 600;
/** Refuse absurd page shapes (a 600 px wide image taller than this is not a document page). */
const MAX_HEIGHT = 2400;
export const PREVIEW_MAX_PDF_BYTES = 30 * 1024 * 1024;

export class PreviewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PreviewError';
  }
}

async function loadPdfjs() {
  // The worker module sets globalThis.pdfjsWorker, so pdf.js runs it in-process (no worker file lookup)
  await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  return import('pdfjs-dist/legacy/build/pdf.mjs');
}

export async function renderFirstPagePng(pdf: Buffer, opts: { width?: number; watermark?: boolean } = {}): Promise<Buffer> {
  if (pdf.length === 0 || pdf.length > PREVIEW_MAX_PDF_BYTES) throw new PreviewError('PDF is empty or too large to preview');
  const width = opts.width ?? PREVIEW_WIDTH;
  const [{ createCanvas }, pdfjs] = await Promise.all([import('@napi-rs/canvas'), loadPdfjs()]);
  const task = pdfjs.getDocument({ data: new Uint8Array(pdf), disableFontFace: true, useSystemFonts: false, verbosity: 0 });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: width / base.width });
    const w = Math.max(1, Math.round(viewport.width));
    const h = Math.max(1, Math.round(viewport.height));
    if (h > MAX_HEIGHT) throw new PreviewError('Page shape is not previewable');
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    await page.render({ canvasContext: ctx as never, canvas: canvas as never, viewport }).promise;
    page.cleanup();
    if (opts.watermark !== false) drawWatermark(ctx as never, w, h);
    return canvas.toBuffer('image/png');
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

/** Word file → page-1 PNG with the watermark (converts with docxToPdf first). */
export async function docxFirstPagePng(docx: Buffer, opts: { width?: number } = {}): Promise<Buffer> {
  const { docxToPdf } = await import('@/lib/documents/convert');
  const { pdf } = await docxToPdf(docx);
  return renderFirstPagePng(pdf, { width: opts.width, watermark: true });
}
