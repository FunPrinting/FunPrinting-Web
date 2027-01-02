import 'server-only';
import { logger } from '@/lib/logger';
/**
 * One interface for document conversion. Routes call docxToPdf / pdfToDocx and
 * never pick a service themselves.
 *
 * DOCX → PDF tries the configured services in order and uses the first that works:
 *   gotenberg (GOTENBERG_URL; our own converter, see the Word--Pdf-Service repo)
 *   → libreoffice (installed on this server)
 * Third-party services only run when DOCX_TO_PDF_ALLOW_EXTERNAL=1, after ours:
 *   cloudmersive (CLOUDMERSIVE_API_KEY) → convertapi (CONVERTAPI_SECRET)
 *   → ilovepdf (ILOVEPDF_PUBLIC_KEY + ILOVEPDF_SECRET_KEY)
 *   → render (RENDER_SERVICE_URL; legacy, the file is uploaded to storage first)
 * Override the order, or drop services, with DOCX_TO_PDF_PROVIDERS="gotenberg,libreoffice".
 * The external switch still applies to an overridden order.
 *
 * PDF → DOCX: libreoffice, then cloudmersive (external, same switch).
 */
export type DocxToPdfProvider = 'gotenberg' | 'cloudmersive' | 'convertapi' | 'ilovepdf' | 'libreoffice' | 'render';
const DEFAULT_ORDER: DocxToPdfProvider[] = ['gotenberg', 'libreoffice', 'cloudmersive', 'convertapi', 'ilovepdf', 'render'];
/** Services run by third parties: the document leaves our servers. */
export const EXTERNAL_PROVIDERS: ReadonlySet<DocxToPdfProvider> = new Set(['cloudmersive', 'convertapi', 'ilovepdf', 'render']);
export function externalConvertersAllowed() {
  return process.env.DOCX_TO_PDF_ALLOW_EXTERNAL === '1';
}
/** Largest DOCX sent to Gotenberg, and largest PDF accepted back. */
export const GOTENBERG_MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const GOTENBERG_MAX_PDF_BYTES = 50 * 1024 * 1024;
const GOTENBERG_DEFAULT_TIMEOUT_MS = 60_000;
function gotenbergBase(): string | null {
  const raw = process.env.GOTENBERG_URL?.trim();
  return raw ? raw.replace(/\/+$/, '') : null;
}
function gotenbergAuthHeader(): Record<string, string> {
  const user = process.env.GOTENBERG_USERNAME;
  const pass = process.env.GOTENBERG_PASSWORD;
  if (!user || !pass) return {};
  return { Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` };
}
function gotenbergTimeoutMs() {
  const n = Number(process.env.GOTENBERG_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : GOTENBERG_DEFAULT_TIMEOUT_MS;
}
/** Reads a response body, giving up once it passes maxBytes. */
async function readCapped(res: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error(`Converter returned ${declared} bytes, over the ${maxBytes} byte limit`);
  if (!res.body) return Buffer.from(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error(`Converter returned more than ${maxBytes} bytes`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}
/** DOCX → PDF on our Gotenberg (POST /forms/libreoffice/convert, multipart "files"). */
export async function convertWithGotenberg(docx: Buffer, opts: { timeoutMs?: number; filename?: string } = {}): Promise<Buffer> {
  const base = gotenbergBase();
  if (!base) throw new Error('GOTENBERG_URL is not set');
  if (docx.length === 0) throw new Error('Empty document');
  if (docx.length > GOTENBERG_MAX_UPLOAD_BYTES) throw new Error(`Document is larger than ${GOTENBERG_MAX_UPLOAD_BYTES} bytes`);
  const form = new FormData();
  // Gotenberg picks the LibreOffice import filter from the file extension.
  form.append(
    'files',
    new Blob([new Uint8Array(docx)], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
    opts.filename || 'document.docx'
  );
  const res = await fetch(`${base}/forms/libreoffice/convert`, {
    method: 'POST',
    headers: gotenbergAuthHeader(),
    body: form,
    signal: AbortSignal.timeout(opts.timeoutMs ?? gotenbergTimeoutMs()),
    cache: 'no-store',
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 200);
    throw new Error(`Gotenberg HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  return readCapped(res, GOTENBERG_MAX_PDF_BYTES);
}
/**
 * Wakes the converter (GET /health) so LibreOffice is up before the user clicks
 * Generate. Fire-and-forget: never throws, never waits longer than timeoutMs.
 */
export function warmConverter(timeoutMs = 5_000): Promise<boolean> {
  const base = gotenbergBase();
  if (!base) return Promise.resolve(false);
  return fetch(`${base}/health`, { method: 'GET', signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' })
    .then((res) => res.ok)
    .catch((err) => {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'Converter warm-up failed');
      return false;
    });
}
export class ConversionError extends Error {
  constructor(
    message: string,
    readonly attempts: Array<{ provider: string; error: string }>
  ) {
    super(message);
    this.name = 'ConversionError';
  }
}

type Provider = { name: DocxToPdfProvider; configured: () => Promise<boolean> | boolean; run: (docx: Buffer) => Promise<Buffer> };

const providers: Record<DocxToPdfProvider, Provider> = {
  gotenberg: {
    name: 'gotenberg',
    configured: () => Boolean(gotenbergBase()),
    run: (docx) => convertWithGotenberg(docx),
  },
  cloudmersive: {
    name: 'cloudmersive',
    configured: () => Boolean(process.env.CLOUDMERSIVE_API_KEY),
    run: async (docx) => (await import('@/lib/cloudmersive')).convertDocxToPdf(docx),
  },
  convertapi: {
    name: 'convertapi',
    configured: () => Boolean(process.env.CONVERTAPI_SECRET),
    run: async (docx) => (await import('@/lib/freeConverters')).convertDocxToPdfViaConvertAPI(docx),
  },
  ilovepdf: {
    name: 'ilovepdf',
    configured: () => Boolean(process.env.ILOVEPDF_PUBLIC_KEY && process.env.ILOVEPDF_SECRET_KEY),
    run: async (docx) => (await import('@/lib/freeConverters')).convertDocxToPdfViaILovePDF(docx),
  },
  libreoffice: {
    name: 'libreoffice',
    configured: async () => (await import('@/lib/libreoffice')).isLibreOfficeAvailable(),
    run: async (docx) => (await import('@/lib/libreoffice')).convertDocxToPdf(docx),
  },
  render: {
    name: 'render',
    configured: () => process.env.RENDER_SERVICE_DISABLED !== '1',
    run: async (docx) => {
      // The Render service downloads the file, so it goes to storage first. It is
      // deleted as soon as the conversion ends; the record (1 h) is the fallback.
      const { uploadGeneratedFile, deleteGeneratedFile } = await import('@/lib/documents/generatedFiles');
      const { convertDocxToPdfSync } = await import('@/lib/renderPdfService');
      const url = await uploadGeneratedFile(docx, 'conversion-input', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', { kind: 'conversion_input' });
      try {
        const result = await convertDocxToPdfSync(url, 60_000, 2);
        if (!result.success || !result.pdfBuffer) throw new Error(result.error || 'Render service conversion failed');
        return Buffer.from(result.pdfBuffer, 'base64');
      } finally {
        await deleteGeneratedFile(url);
      }
    },
  },
};

/** The services docxToPdf will try, in order (external ones removed unless allowed). */
export function docxToPdfOrder(requested?: DocxToPdfProvider[]): DocxToPdfProvider[] {
  let names = requested;
  if (!names) {
    const raw = process.env.DOCX_TO_PDF_PROVIDERS?.trim();
    const parsed = raw ? raw.split(',').map((s) => s.trim().toLowerCase()).filter((s): s is DocxToPdfProvider => s in providers) : [];
    names = parsed.length ? parsed : DEFAULT_ORDER;
  }
  return externalConvertersAllowed() ? names : names.filter((n) => !EXTERNAL_PROVIDERS.has(n));
}

function looksLikePdf(buf: Buffer) {
  return buf.length > 100 && buf.toString('ascii', 0, 5) === '%PDF-';
}

/** DOCX → PDF with the first configured service that succeeds. Throws ConversionError. */
export async function docxToPdf(docx: Buffer, opts: { providers?: DocxToPdfProvider[] } = {}): Promise<{ pdf: Buffer; provider: DocxToPdfProvider }> {
  const attempts: Array<{ provider: string; error: string }> = [];
  for (const name of docxToPdfOrder(opts.providers)) {
    const p = providers[name];
    if (!(await p.configured())) continue;
    try {
      const pdf = await p.run(docx);
      if (!looksLikePdf(pdf)) throw new Error('Service did not return a PDF');
      return { pdf, provider: name };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      attempts.push({ provider: name, error });
      logger.warn({ provider: name, err: error }, 'DOCX to PDF conversion failed, trying the next service');
    }
  }
  throw new ConversionError(attempts.length ? 'All PDF conversion services failed' : 'No PDF conversion service is configured', attempts);
}

/** PDF → DOCX (LibreOffice, then Cloudmersive when external services are allowed). Throws ConversionError. */
export async function pdfToDocx(pdf: Buffer): Promise<{ docx: Buffer; provider: 'cloudmersive' | 'libreoffice' }> {
  const attempts: Array<{ provider: string; error: string }> = [];
  const lo = await import('@/lib/libreoffice');
  if (await lo.isLibreOfficeAvailable()) {
    try {
      return { docx: await lo.convertPdfToDocx(pdf), provider: 'libreoffice' };
    } catch (err) {
      attempts.push({ provider: 'libreoffice', error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (externalConvertersAllowed() && process.env.CLOUDMERSIVE_API_KEY) {
    try {
      return { docx: await (await import('@/lib/cloudmersive')).convertPdfToDocx(pdf), provider: 'cloudmersive' };
    } catch (err) {
      attempts.push({ provider: 'cloudmersive', error: err instanceof Error ? err.message : String(err) });
    }
  }
  throw new ConversionError(attempts[0]?.error || 'No PDF to Word conversion service is configured', attempts);
}
