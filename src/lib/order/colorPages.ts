/**
 * Which pages of a PDF have colour, found in the browser before upload.
 *
 * Each page is rendered tiny (56 px wide) with pdfjs (which parses in its own worker), one
 * page per idle callback, and its pixels are classified by isColorPage. Limits: 200 pages,
 * 25 MB and 3 s in total; past any of them the answer is null (no suggestion is shown).
 *
 * isColorPage and countColorPixels are pure and unit-tested with synthetic image data.
 */

export interface ColorClassifierOptions {
  /** max(r,g,b) − min(r,g,b) above this is a coloured pixel (0–255). */
  chroma?: number;
  /** Pixels with max(r,g,b) below this are near-black and ignored. */
  black?: number;
  /** Pixels with min(r,g,b) above this are near-white and ignored. */
  white?: number;
  /** Share of all pixels that must be coloured for the page to count (0.005 = 0.5%). */
  minShare?: number;
}

export const COLOR_DEFAULTS: Required<ColorClassifierOptions> = { chroma: 48, black: 40, white: 230, minShare: 0.005 };

/** Coloured pixels in RGBA data (transparent pixels are skipped). */
export function countColorPixels(data: ArrayLike<number>, opts: ColorClassifierOptions = {}): { color: number; total: number } {
  const { chroma, black, white } = { ...COLOR_DEFAULTS, ...opts };
  let color = 0;
  let total = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    total++;
    if (data[i + 3] < 16) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max < black || min > white) continue;
    if (max - min > chroma) color++;
  }
  return { color, total };
}

/** Whether a rendered page counts as a colour page (a small coloured logo does not). */
export function isColorPage(data: ArrayLike<number>, opts: ColorClassifierOptions = {}): boolean {
  const { color, total } = countColorPixels(data, opts);
  const minShare = opts.minShare ?? COLOR_DEFAULTS.minShare;
  return total > 0 && color / total > minShare;
}

export const COLOR_SCAN_LIMITS = { maxPages: 200, maxBytes: 25 * 1024 * 1024, budgetMs: 3000, width: 56 };

const idle = () =>
  new Promise<void>((resolve) => {
    const w = globalThis as typeof globalThis & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
    if (w.requestIdleCallback) w.requestIdleCallback(() => resolve(), { timeout: 200 });
    else setTimeout(resolve, 0);
  });

/**
 * The 1-based colour pages of a PDF, or null when they could not be checked in time
 * (too many pages, too big, too slow, not readable). Browser only.
 */
export async function detectColorPages(file: File, signal?: AbortSignal, limits = COLOR_SCAN_LIMITS): Promise<number[] | null> {
  if (typeof document === 'undefined' || file.size > limits.maxBytes) return null;
  const started = performance.now();
  let doc: PdfDoc | null = null;
  try {
    const pdfjs = await import('pdfjs-dist');
    pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
    doc = (await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise) as unknown as PdfDoc;
    if (!doc || doc.numPages > limits.maxPages) return null;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const found: number[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      if (signal?.aborted || performance.now() - started > limits.budgetMs) return null;
      await idle();
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: limits.width / base.width });
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, canvas } as never).promise;
      if (isColorPage(ctx.getImageData(0, 0, canvas.width, canvas.height).data)) found.push(n);
      page.cleanup?.();
    }
    return performance.now() - started > limits.budgetMs ? null : found;
  } catch {
    return null;
  } finally {
    void doc?.destroy().catch(() => undefined);
  }
}

interface PdfDoc {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
  destroy(): Promise<void>;
}

interface PdfPage {
  getViewport(o: { scale: number }): { width: number; height: number };
  render(o: unknown): { promise: Promise<void> };
  cleanup?: () => void;
}
