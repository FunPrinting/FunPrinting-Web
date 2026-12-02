import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uploadFile } from '@/lib/order/client';

interface RecordedXhr {
  method: string;
  url: string;
  timeout: number;
}

function stubSuccessXhr(recorded: RecordedXhr[]) {
  class MockXMLHttpRequest {
    timeout = 0;
    status = 200;
    response: unknown = null;
    responseType = '';
    upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = {
      onprogress: null,
    };
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    onload: (() => void) | null = null;
    private method = '';
    private url = '';

    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }

    setRequestHeader() {}

    abort() {}

    send() {
      recorded.push({ method: this.method, url: this.url, timeout: this.timeout });
      queueMicrotask(() => {
        this.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
        this.onload?.();
      });
    }
  }

  vi.stubGlobal('XMLHttpRequest', MockXMLHttpRequest);
}

describe('uploadFile', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sets XHR timeout, bumps progress past 90%, and retries finalize once on 5xx without re-uploading to R2', async () => {
    const xhrs: RecordedXhr[] = [];
    stubSuccessXhr(xhrs);

    let finalizeCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/upload-presign') {
        return new Response(
          JSON.stringify({
            supported: true,
            uploadUrl: 'https://r2.example.com/put',
            fileUrl: 'https://cdn.example.com/file.pdf',
            contentType: 'application/pdf',
          }),
          { status: 200 }
        );
      }
      if (url === '/api/upload-finalize') {
        finalizeCalls += 1;
        if (finalizeCalls === 1) {
          return new Response(JSON.stringify({ error: 'temporary' }), { status: 502 });
        }
        return new Response(JSON.stringify({ success: true, receipt: 'rcpt_1', pageCount: 3 }), { status: 200 });
      }
      throw new Error(`Unexpected URL ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const progress: number[] = [];
    const file = new File(['hello'], 'doc.pdf', { type: 'application/pdf' });
    const result = await uploadFile(file, (p) => progress.push(p));

    expect(result).toEqual({ receipt: 'rcpt_1', pageCount: 3 });
    expect(xhrs).toEqual([{ method: 'PUT', url: 'https://r2.example.com/put', timeout: 120_000 }]);
    expect(finalizeCalls).toBe(2);
    expect(progress).toEqual([0.9, 0.92, 1]);
  });

  it('aborts a stalled finalize request after 65s, retries once, and recovers when the retry succeeds', async () => {
    const xhrs: RecordedXhr[] = [];
    stubSuccessXhr(xhrs);

    let finalizeCalls = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/upload-presign') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              supported: true,
              uploadUrl: 'https://r2.example.com/put',
              fileUrl: 'https://cdn.example.com/file.pdf',
              contentType: 'application/pdf',
            }),
            { status: 200 }
          )
        );
      }
      if (url === '/api/upload-finalize') {
        finalizeCalls += 1;
        if (finalizeCalls === 1) {
          return new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
              once: true,
            });
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify({ success: true, receipt: 'rcpt_2', pageCount: 1 }), { status: 200 })
        );
      }
      throw new Error(`Unexpected URL ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const file = new File(['hello'], 'stalled.pdf', { type: 'application/pdf' });
    const promise = uploadFile(file, () => {});
    await vi.advanceTimersByTimeAsync(65_000);
    const result = await promise;

    expect(result).toEqual({ receipt: 'rcpt_2', pageCount: 1 });
    expect(xhrs).toHaveLength(1);
    expect(finalizeCalls).toBe(2);
  });

  it('surfaces timeout error when finalize stalls on both attempts', async () => {
    stubSuccessXhr([]);

    let finalizeCalls = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/upload-presign') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              supported: true,
              uploadUrl: 'https://r2.example.com/put',
              fileUrl: 'https://cdn.example.com/file.pdf',
              contentType: 'application/pdf',
            }),
            { status: 200 }
          )
        );
      }
      if (url === '/api/upload-finalize') {
        finalizeCalls += 1;
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
            once: true,
          });
        });
      }
      throw new Error(`Unexpected URL ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const file = new File(['hello'], 'forever.pdf', { type: 'application/pdf' });
    const promise = uploadFile(file, () => {});
    const expectation = expect(promise).rejects.toThrow('Processing timed out. Please tap Retry.');
    await vi.advanceTimersByTimeAsync(65_000);
    await vi.advanceTimersByTimeAsync(65_000);
    await expectation;
    expect(finalizeCalls).toBe(2);
  });

  it('does not retry non-retryable 401 finalize errors', async () => {
    stubSuccessXhr([]);

    let finalizeCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/upload-presign') {
        return new Response(
          JSON.stringify({
            supported: true,
            uploadUrl: 'https://r2.example.com/put',
            fileUrl: 'https://cdn.example.com/file.pdf',
            contentType: 'application/pdf',
          }),
          { status: 200 }
        );
      }
      if (url === '/api/upload-finalize') {
        finalizeCalls += 1;
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }
      throw new Error(`Unexpected URL ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const file = new File(['hello'], 'unauth.pdf', { type: 'application/pdf' });
    await expect(uploadFile(file, () => {})).rejects.toThrow('Please sign in again to upload.');
    expect(finalizeCalls).toBe(1);
  });
});
