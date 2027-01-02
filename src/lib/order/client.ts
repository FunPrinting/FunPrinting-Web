'use client';

/**
 * Browser I/O for the order page: counting pages and uploading files.
 * The server recounts every upload; these counts are only for the price preview.
 *
 * When Cloudflare R2 presigned uploads are active, files upload directly from the
 * browser to R2 (bypassing Vercel's 4.5 MB request-body limit, supporting up to 50 MB).
 */
import { fileKind } from '@/lib/order/files';

export class PageCountError extends Error {}

function base64Of(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const XHR_UPLOAD_TIMEOUT_MS = 120_000;
const FINALIZE_TIMEOUT_MS = 65_000;

function putFileWithProgress(
  uploadUrl: string,
  file: File,
  contentType: string,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new DOMException('Upload aborted', 'AbortError'));
    }
    const xhr = new XMLHttpRequest();
    const onAbort = () => {
      xhr.abort();
      reject(new DOMException('Upload aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.open('PUT', uploadUrl);
    xhr.timeout = XHR_UPLOAD_TIMEOUT_MS;
    xhr.setRequestHeader('Content-Type', contentType);
    if (onProgress) {
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    }
    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Direct upload to storage failed. Check your connection and R2 CORS settings.'));
    };
    xhr.ontimeout = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('The upload took too long. Check your connection and try again.'));
    };
    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      reject(new Error(`Storage upload failed (${xhr.status})`));
    };
    xhr.send(file);
  });
}

async function requestPresignedUpload(file: File, purpose: 'order' | 'template' | 'preview') {
  const res = await fetch('/api/upload-presign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: file.name,
      contentType: file.type,
      fileSize: file.size,
      purpose,
    }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.error || `Upload preparation failed (${res.status})`);
  }
  return data as { supported: boolean; uploadUrl?: string; fileUrl?: string; contentType?: string };
}

/** Page count for the preview. Images are one page. */
export async function countPages(file: File): Promise<{ pages: number; estimated: boolean }> {
  const kind = fileKind(file);
  if (kind === 'pdf') {
    // Counted locally: fast, and works for guests. The upload recounts on the server.
    try {
      const { PDFDocument } = await import('pdf-lib');
      const doc = await PDFDocument.load(await file.arrayBuffer(), { ignoreEncryption: true });
      return { pages: Math.max(1, doc.getPageCount()), estimated: false };
    } catch {
      throw new PageCountError(`We couldn’t read “${file.name}”. It may be damaged or password-protected.`);
    }
  }
  if (kind === 'word') {
    let payload: Record<string, string> | null = null;
    try {
      const presign = await requestPresignedUpload(file, 'preview');
      if (presign?.supported && presign.uploadUrl && presign.fileUrl) {
        await putFileWithProgress(presign.uploadUrl, file, presign.contentType || 'application/octet-stream');
        payload = { fileUrl: presign.fileUrl };
      }
    } catch {
      // Fall back to base64 when file fits inside request limits
    }
    if (!payload) {
      payload = { docxBuffer: base64Of(await file.arrayBuffer()) };
    }
    const res = await fetch('/api/parse-docx-structure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    if (!res?.ok || !data?.success || !data.totalPages) {
      throw new PageCountError(`We couldn’t count the pages of “${file.name}”. Save it as a PDF and try again.`);
    }
    return { pages: data.totalPages, estimated: Boolean(data.estimated) };
  }
  if (kind === 'image') return { pages: 1, estimated: false };
  throw new PageCountError(`“${file.name}” isn’t a supported file. Use PDF, Word or an image.`);
}

/** An image's pixel size, read in the browser without uploading; null if it can't be decoded. */
export function readImageSize(file: File): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    const done = (v: { width: number; height: number } | null) => {
      URL.revokeObjectURL(url);
      resolve(v);
    };
    img.onload = () => done(img.naturalWidth && img.naturalHeight ? { width: img.naturalWidth, height: img.naturalHeight } : null);
    img.onerror = () => done(null);
    img.src = url;
  });
}

export interface UploadResult {
  receipt: string;
  pageCount?: number;
}

const SERVER_FALLBACK_MAX_BYTES = 4 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

function uploadViaMultipart(
  file: File,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal
): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new DOMException('Upload aborted', 'AbortError'));
    }

    const xhr = new XMLHttpRequest();
    const onAbort = () => {
      xhr.abort();
      reject(new DOMException('Upload aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.open('POST', '/api/upload-file');
    xhr.timeout = XHR_UPLOAD_TIMEOUT_MS;
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('The upload failed. Check your connection and try again.'));
    };
    xhr.ontimeout = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('The upload took too long. Check your connection and try again.'));
    };
    xhr.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      const data = xhr.response as { success?: boolean; error?: string; receipt?: string; pageCount?: number } | null;
      if (xhr.status >= 200 && xhr.status < 300 && data?.success && data.receipt) {
        return resolve({ receipt: data.receipt, pageCount: data.pageCount });
      }
      if (xhr.status === 413) return reject(new Error(`“${file.name}” is too large. The limit is 50 MB.`));
      if (xhr.status === 401) return reject(new Error('Please sign in again to upload.'));
      reject(new Error(data?.error || (xhr.status >= 500 ? 'Server error while uploading. Please try again.' : `Upload failed (${xhr.status})`)));
    };
    const body = new FormData();
    body.append('file', file);
    xhr.send(body);
  });
}

async function finalizeDirectUploadOnce(
  fileUrl: string,
  fileName: string,
  fileType: string,
  signal?: AbortSignal
): Promise<{
  status: number;
  data: { success?: boolean; error?: string; receipt?: string; pageCount?: number } | null;
}> {
  if (signal?.aborted) {
    throw new DOMException('Upload aborted', 'AbortError');
  }
  const attemptController = new AbortController();
  let timedOut = false;
  const onCallerAbort = () => attemptController.abort();
  signal?.addEventListener('abort', onCallerAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    attemptController.abort();
  }, FINALIZE_TIMEOUT_MS);

  try {
    const finRes = await fetch('/api/upload-finalize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileUrl, fileName, fileType }),
      signal: attemptController.signal,
    });
    const finData = await finRes.json().catch(() => null);
    return { status: finRes.status, data: finData };
  } catch (err) {
    if (signal?.aborted) {
      throw new DOMException('Upload aborted', 'AbortError');
    }
    if (timedOut) {
      return Promise.reject(Object.assign(new Error('Processing timed out. Please tap Retry.'), { name: 'FinalizeTimeoutError' }));
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onCallerAbort);
  }
}

async function finalizeDirectUpload(
  fileUrl: string,
  fileName: string,
  fileType: string,
  signal?: AbortSignal
): Promise<UploadResult> {
  const nonRetryable = (msg: string) => Object.assign(new Error(msg), { retryable: false });
  let lastError: unknown;

  // Retry once for transient network/timeout/5xx stalls since the object is already in R2.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { status, data } = await finalizeDirectUploadOnce(fileUrl, fileName, fileType, signal);
      if (status === 401) throw nonRetryable('Please sign in again to upload.');
      if (status === 413) throw nonRetryable(`“${fileName}” is too large. The limit is 50 MB.`);
      if (status >= 200 && status < 300 && data?.success && data.receipt) {
        return { receipt: data.receipt, pageCount: data.pageCount };
      }
      const message =
        data?.error ||
        (status >= 500 ? 'Server error while processing upload. Please try again.' : `Upload failed (${status})`);
      throw Object.assign(new Error(message), { retryable: status >= 500 });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError' || signal?.aborted) {
        throw err;
      }
      const retryable =
        (err as { retryable?: boolean })?.retryable !== undefined
          ? Boolean((err as { retryable?: boolean }).retryable)
          : true;
      lastError = err;
      if (!retryable || attempt === 1) {
        throw err;
      }
    }
  }

  throw lastError;
}

/** Uploads one file with real progress (uses direct R2 presigned PUT when configured, falling back to /api/upload-file for <=4 MB). */
export async function uploadFile(
  file: File,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal
): Promise<UploadResult> {
  if (signal?.aborted) {
    throw new DOMException('Upload aborted', 'AbortError');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error(`“${file.name}” is too large. The limit is 50 MB.`);
  }

  // 1. Try direct browser-to-R2 presigned upload (bypasses Vercel 4.5 MB payload limit)
  const presignRes = await fetch('/api/upload-presign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: file.name,
      contentType: file.type,
      fileSize: file.size,
      purpose: 'order',
    }),
    signal,
  });

  if (presignRes.status === 401) throw new Error('Please sign in again to upload.');
  if (presignRes.status === 413) throw new Error(`“${file.name}” is too large. The limit is 50 MB.`);
  const presignData = await presignRes.json().catch(() => null);
  if (!presignRes.ok) {
    throw new Error(presignData?.error || `Upload failed (${presignRes.status})`);
  }

  if (presignData?.supported && presignData.uploadUrl && presignData.fileUrl) {
    try {
      await putFileWithProgress(
        presignData.uploadUrl,
        file,
        presignData.contentType || file.type || 'application/octet-stream',
        (p) => onProgress(p * 0.9),
        signal
      );
    } catch (directErr) {
      if ((directErr as { name?: string })?.name === 'AbortError' || signal?.aborted) {
        throw directErr;
      }
      // Mobile carriers/CORS can block direct R2 PUT; fall back through same-origin /api/upload-file when under Vercel's 4.5 MB cap
      if (file.size <= SERVER_FALLBACK_MAX_BYTES) {
        return uploadViaMultipart(file, onProgress, signal);
      }
      // For larger files, retry direct PUT once before surfacing the error
      await putFileWithProgress(
        presignData.uploadUrl,
        file,
        presignData.contentType || file.type || 'application/octet-stream',
        (p) => onProgress(p * 0.9),
        signal
      );
    }

    onProgress(0.92);
    const result = await finalizeDirectUpload(
      presignData.fileUrl,
      file.name,
      presignData.contentType || file.type,
      signal
    );
    onProgress(1);
    return result;
  }

  // 2. Fallback to legacy multipart upload (when R2 is not configured)
  return uploadViaMultipart(file, onProgress, signal);
}
