import { beforeEach, describe, expect, it, vi } from 'vitest';

const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(200, 0x20)]);
const calls = vi.hoisted(() => ({ order: [] as string[], fail: new Set<string>(), loAvailable: false }));
const ok = (name: string) => async () => {
  calls.order.push(name);
  if (calls.fail.has(name)) throw new Error(`${name} broke`);
  return Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(200, 0x20)]);
};
vi.mock('@/lib/cloudmersive', () => ({ convertDocxToPdf: vi.fn(ok('cloudmersive')), convertPdfToDocx: vi.fn(async () => Buffer.from('docx-cm')) }));
vi.mock('@/lib/freeConverters', () => ({ convertDocxToPdfViaConvertAPI: vi.fn(ok('convertapi')), convertDocxToPdfViaILovePDF: vi.fn(ok('ilovepdf')) }));
vi.mock('@/lib/libreoffice', () => ({
  isLibreOfficeAvailable: vi.fn(async () => calls.loAvailable),
  convertDocxToPdf: vi.fn(ok('libreoffice')),
  convertPdfToDocx: vi.fn(async () => Buffer.from('docx-lo')),
}));
vi.mock('@/lib/documents/generatedFiles', () => ({ uploadGeneratedFile: vi.fn(async () => 'https://x/f'), deleteGeneratedFile: vi.fn(async () => {}) }));
vi.mock('@/lib/renderPdfService', () => ({
  convertDocxToPdfSync: vi.fn(async () => {
    calls.order.push('render');
    return { success: true, pdfBuffer: PDF.toString('base64') };
  }),
}));

import { ConversionError, convertWithGotenberg, docxToPdf, docxToPdfOrder, GOTENBERG_MAX_UPLOAD_BYTES, pdfToDocx, warmConverter } from '@/lib/documents/convert';

const DOCX = Buffer.from('PK\u0003\u0004 fake docx');

function gotenbergFetch(impl?: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fn = vi.fn(async (url: string | URL, init: RequestInit = {}) => {
    calls.order.push('gotenberg');
    return impl ? impl(String(url), init) : new Response(new Uint8Array(PDF), { headers: { 'content-type': 'application/pdf' } });
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

beforeEach(() => {
  calls.order.length = 0;
  calls.fail.clear();
  calls.loAvailable = false;
  for (const k of ['GOTENBERG_URL', 'GOTENBERG_USERNAME', 'GOTENBERG_PASSWORD', 'GOTENBERG_TIMEOUT_MS', 'DOCX_TO_PDF_ALLOW_EXTERNAL', 'DOCX_TO_PDF_PROVIDERS', 'CLOUDMERSIVE_API_KEY', 'CONVERTAPI_SECRET', 'ILOVEPDF_PUBLIC_KEY', 'ILOVEPDF_SECRET_KEY', 'RENDER_SERVICE_DISABLED']) vi.stubEnv(k, '');
});

describe('provider order', () => {
  it('puts Gotenberg first and drops external services by default', () => {
    expect(docxToPdfOrder()).toEqual(['gotenberg', 'libreoffice']);
  });
  it('adds external services after ours only when DOCX_TO_PDF_ALLOW_EXTERNAL=1', () => {
    vi.stubEnv('DOCX_TO_PDF_ALLOW_EXTERNAL', '1');
    expect(docxToPdfOrder()).toEqual(['gotenberg', 'libreoffice', 'cloudmersive', 'convertapi', 'ilovepdf', 'render']);
    vi.stubEnv('DOCX_TO_PDF_ALLOW_EXTERNAL', 'true'); // only "1" counts
    expect(docxToPdfOrder()).toEqual(['gotenberg', 'libreoffice']);
  });
  it('applies the switch to DOCX_TO_PDF_PROVIDERS and to an explicit list', () => {
    vi.stubEnv('DOCX_TO_PDF_PROVIDERS', 'cloudmersive, libreoffice, gotenberg, bogus');
    expect(docxToPdfOrder()).toEqual(['libreoffice', 'gotenberg']);
    expect(docxToPdfOrder(['cloudmersive', 'gotenberg'])).toEqual(['gotenberg']);
    vi.stubEnv('DOCX_TO_PDF_ALLOW_EXTERNAL', '1');
    expect(docxToPdfOrder()).toEqual(['cloudmersive', 'libreoffice', 'gotenberg']);
  });
});

describe('docxToPdf', () => {
  it('uses Gotenberg when configured', async () => {
    vi.stubEnv('GOTENBERG_URL', 'https://convert.example.com');
    vi.stubEnv('CLOUDMERSIVE_API_KEY', 'k');
    calls.loAvailable = true;
    gotenbergFetch();
    const { provider, pdf } = await docxToPdf(DOCX);
    expect(provider).toBe('gotenberg');
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(calls.order).toEqual(['gotenberg']);
  });

  it('never calls an external service when the switch is off, even with keys set', async () => {
    vi.stubEnv('CLOUDMERSIVE_API_KEY', 'k');
    vi.stubEnv('CONVERTAPI_SECRET', 's');
    const fetchMock = gotenbergFetch();
    await expect(docxToPdf(DOCX)).rejects.toBeInstanceOf(ConversionError);
    expect(calls.order).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to local LibreOffice when Gotenberg fails', async () => {
    vi.stubEnv('GOTENBERG_URL', 'https://convert.example.com');
    calls.loAvailable = true;
    gotenbergFetch(() => new Response('LibreOffice crashed', { status: 503 }));
    const { provider } = await docxToPdf(DOCX);
    expect(provider).toBe('libreoffice');
    expect(calls.order).toEqual(['gotenberg', 'libreoffice']);
  });

  it('falls back to external services only when allowed, and reports every attempt', async () => {
    vi.stubEnv('GOTENBERG_URL', 'https://convert.example.com');
    vi.stubEnv('CLOUDMERSIVE_API_KEY', 'k');
    gotenbergFetch(() => Promise.reject(new TypeError('fetch failed')));
    const err = await docxToPdf(DOCX).catch((e) => e);
    expect(err).toBeInstanceOf(ConversionError);
    expect(err.attempts).toEqual([{ provider: 'gotenberg', error: 'fetch failed' }]);

    calls.order.length = 0;
    vi.stubEnv('DOCX_TO_PDF_ALLOW_EXTERNAL', '1');
    vi.stubEnv('RENDER_SERVICE_DISABLED', '1');
    const { provider } = await docxToPdf(DOCX);
    expect(provider).toBe('cloudmersive');
    expect(calls.order).toEqual(['gotenberg', 'cloudmersive']);
  });

  it('treats a non-PDF answer from Gotenberg as a failure', async () => {
    vi.stubEnv('GOTENBERG_URL', 'https://convert.example.com');
    calls.loAvailable = true;
    gotenbergFetch(() => new Response('<html>proxy error</html>', { status: 200 }));
    expect((await docxToPdf(DOCX)).provider).toBe('libreoffice');
  });
});

describe('convertWithGotenberg request', () => {
  it('posts the file as multipart "files" with basic auth and a timeout', async () => {
    vi.stubEnv('GOTENBERG_URL', 'https://convert.example.com/');
    vi.stubEnv('GOTENBERG_USERNAME', 'funprinting');
    vi.stubEnv('GOTENBERG_PASSWORD', 's3cret');
    const fetchMock = gotenbergFetch();
    await convertWithGotenberg(DOCX);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://convert.example.com/forms/libreoffice/convert');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from('funprinting:s3cret').toString('base64')}`);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const form = init.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    const file = form.get('files') as File;
    expect(file.name).toBe('document.docx');
    expect(file.type).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(Buffer.from(await file.arrayBuffer()).equals(DOCX)).toBe(true);
  });

  it('sends no Authorization header without credentials', async () => {
    vi.stubEnv('GOTENBERG_URL', 'http://localhost:3000');
    const fetchMock = gotenbergFetch();
    await convertWithGotenberg(DOCX);
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toEqual({});
  });

  it('refuses oversized uploads without contacting the server', async () => {
    vi.stubEnv('GOTENBERG_URL', 'https://convert.example.com');
    const fetchMock = gotenbergFetch();
    await expect(convertWithGotenberg(Buffer.alloc(GOTENBERG_MAX_UPLOAD_BYTES + 1))).rejects.toThrow(/larger than/);
    await expect(convertWithGotenberg(Buffer.alloc(0))).rejects.toThrow(/Empty/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses an oversized PDF answer', async () => {
    vi.stubEnv('GOTENBERG_URL', 'https://convert.example.com');
    gotenbergFetch(() => new Response('x', { headers: { 'content-length': String(60 * 1024 * 1024) } }));
    await expect(convertWithGotenberg(DOCX)).rejects.toThrow(/byte limit/);
  });

  it('includes the HTTP status in errors', async () => {
    vi.stubEnv('GOTENBERG_URL', 'https://convert.example.com');
    gotenbergFetch(() => new Response('Unauthorized', { status: 401 }));
    await expect(convertWithGotenberg(DOCX)).rejects.toThrow('Gotenberg HTTP 401: Unauthorized');
  });
});

describe('warmConverter', () => {
  it('GETs /health and never throws', async () => {
    vi.stubEnv('GOTENBERG_URL', 'https://convert.example.com');
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(async () => new Response('{"status":"up"}'));
    vi.stubGlobal('fetch', fetchMock);
    await expect(warmConverter()).resolves.toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://convert.example.com/health');
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('down'))));
    await expect(warmConverter()).resolves.toBe(false);
  });
  it('does nothing when Gotenberg is not configured', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(warmConverter()).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('pdfToDocx', () => {
  it('uses LibreOffice first and Cloudmersive only when external services are allowed', async () => {
    vi.stubEnv('CLOUDMERSIVE_API_KEY', 'k');
    await expect(pdfToDocx(PDF)).rejects.toBeInstanceOf(ConversionError);
    vi.stubEnv('DOCX_TO_PDF_ALLOW_EXTERNAL', '1');
    expect((await pdfToDocx(PDF)).provider).toBe('cloudmersive');
    calls.loAvailable = true;
    expect((await pdfToDocx(PDF)).provider).toBe('libreoffice');
  });
});
