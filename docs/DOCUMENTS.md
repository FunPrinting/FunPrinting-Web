# Documents: conversion and stored files

Code: `src/lib/documents/`.

## Downloading stored files (`fileUrls.ts`)

The server downloads files in several places: order files for the viewer, template Word files, and files users upload while creating templates. Many of those URLs come from a request body, or from a database field that was written from one. All of them go through `fetchTrustedFile`, so the server can't be made to fetch internal addresses or other sites (SSRF).

| Rule | Detail |
|---|---|
| Scheme | `https` only, default port, no `user:password@` |
| Hosts | `res.cloudinary.com/<CLOUDINARY_CLOUD_NAME>/…`; `objectstorage.<OCI_REGION>.oraclecloud.com` in `OCI_NAMESPACE` / `OCI_BUCKET_NAME` (direct or pre-authenticated URLs); anything listed in `FILE_URL_HOSTS` (`host` or `host/path-prefix`) |
| Redirects | Followed only to allowed hosts, at most 3 |
| Size and time | 50 MB by default (20 MB for templates), 30 s timeout; the body is counted while streaming |
| Errors | `FileFetchError` with the status to return: 400 not our file, 404, 413 too large, 502 storage error |

`isTrustedFileUrl` is also used before a URL is saved (template create and admin save) so only our own files are stored. `decodeBase64File` limits base64 uploads in JSON bodies.

## Converting (`convert.ts`)

| Function | Services, in order |
|---|---|
| `docxToPdf(buffer)` | **Gotenberg** (ours) → LibreOffice (local) → *external, only with `DOCX_TO_PDF_ALLOW_EXTERNAL=1`:* Cloudmersive → ConvertAPI → iLovePDF → Render service |
| `pdfToDocx(buffer)` | LibreOffice → *external:* Cloudmersive |

A service is used only when it is configured (its keys are set, or LibreOffice is installed). The first success wins; a result that isn't a PDF counts as a failure. If all fail, `ConversionError` lists every attempt (logged). `DOCX_TO_PDF_PROVIDERS` changes the order or drops services; external services are still removed unless `DOCX_TO_PDF_ALLOW_EXTERNAL=1`.

The privacy page says documents are converted on our own server. Keep `DOCX_TO_PDF_ALLOW_EXTERNAL` unset in production; turn it on only as an emergency fallback (and update the privacy page if it stays on).

| Service | Configuration | Notes |
|---|---|---|
| Gotenberg | `GOTENBERG_URL`, `GOTENBERG_USERNAME`, `GOTENBERG_PASSWORD`, optional `GOTENBERG_TIMEOUT_MS` (60 s) | Our converter on the Oracle VM (repo `Word--Pdf-Service`, `DEPLOY.md`). `POST /forms/libreoffice/convert`, multipart `files`, basic auth. Uploads over 25 MB are refused before sending; a PDF over 50 MB is dropped while streaming |
| LibreOffice | installed `soffice` (or `LIBREOFFICE_PATH`) | Not on Vercel. No shell; own temp folder and profile; 90 s timeout |
| Cloudmersive | `CLOUDMERSIVE_API_KEY` | External |
| ConvertAPI | `CONVERTAPI_SECRET` | External. Secret sent in a header, not the URL; download links must be on `convertapi.com` |
| iLovePDF | `ILOVEPDF_PUBLIC_KEY`, `ILOVEPDF_SECRET_KEY` | External. Task server must be an `ilovepdf.com` host |
| Render service | `RENDER_SERVICE_URL` (default fly.dev); `RENDER_SERVICE_DISABLED=1` to turn off | External, legacy. Slowest; the file is uploaded to storage first |

Page counts for uploads (`src/lib/uploads/pageCount.ts`) and print-ready uploads (`printReady.ts`) use Gotenberg and LibreOffice first (then Cloudmersive/ConvertAPI only if external services are allowed), then estimate from the text.

### Warm-up

`warmConverter()` sends `GET ${GOTENBERG_URL}/health` (no auth, 5 s timeout, never throws). The template fill page calls `POST /api/templates/warm` on load (rate limited: 10 per minute per IP), which answers 202 at once and runs the warm-up in `after()`, so LibreOffice is running when the user clicks Generate.

## Template previews (`src/lib/previews/`)

Page 1 as a PNG about 600 px wide, with a diagonal, semi-transparent "FunPrinting preview"
watermark burned into the pixels (`watermark.ts`).

**How it renders**: Word → PDF with `docxToPdf` (our Gotenberg first), then page 1 is drawn
on the server with pdf.js (`pdfjs-dist`, already a dependency) onto an `@napi-rs/canvas`
canvas (`render.ts`). Gotenberg can't do this step: its LibreOffice route only outputs PDF
and its PDF engines route only merges/converts PDFs, so an image renderer is needed on our
side either way. `@napi-rs/canvas` (the one added dependency; pdf.js already listed it as
optional) ships prebuilt binaries for linux-x64-gnu (Vercel) and arm64, with no system
libraries; it and `pdfjs-dist` are in `serverExternalPackages`. pdf.js's worker module is
imported in-process, so no worker file has to be found at runtime.

| What | When | Stored |
|---|---|---|
| Card preview (`templatePreview.ts`) | In `after()` on `POST /api/templates/create` and `POST /api/templates/[id]/update-file`, so saving is not slowed | Storage layer, `templates/previews/<id>/`, URL in `DynamicTemplate.previewUrl`; the previous image is deleted. On failure: logged, no preview |
| Live preview `POST /api/templates/[id]/preview { formData }` | "Preview my first page" on the fill page | Not stored: the PNG is the response (`Cache-Control: private, no-store`) |

Live preview access: signed-in users, 10 per 10 minutes each (`templatePreviewRateLimit`);
private templates only for their creator or an admin (404 otherwise); paid templates are
allowed without a purchase because the image is watermarked and shows page 1 only. Errors:
401, 404, 413 (answers over 50 KB), 429, 503 (no converter worked).

`previewUrl` is returned by `GET /api/templates/[id]` (it is not the product) and shown on
the fill page. Listing and search cards are not changed here.

## Template routes

| Route | Access | What it does |
|---|---|---|
| `POST /api/templates/[id]/preview` | Sign-in; rate-limited; template access | Watermarked page-1 PNG of the filled template (see Template previews) |
| `POST /api/templates/warm` | Anyone; rate-limited | Wakes the converter (see Warm-up) |
| `POST /api/templates/generate-fill-pdf` | Sign-in; paid templates need a purchase | Fills the Word file, returns it and a job id; the PDF is made in the background (`after()`) |
| `GET /api/templates/generation-status/[jobId]` | The user who started the job | Progress, PDF and Word URLs (jobs last an hour) |
| `POST /api/templates/download-filled` | Sign-in | Fills a Word file the user is building a template from |
| `POST /api/extract-placeholders` | Sign-in | Lists `{{placeholders}}` in an uploaded Word file |
| `POST /api/upload-raw-file` | Sign-in | Stores a Word or PDF file (type checked from content, 20 MB) |
| `POST /api/parse-docx-structure` | Anyone; rate-limited | Page count preview for the order page |
| `GET /api/admin/pdf-viewer` | Customers: files of their own order; admins: any of our files | Previews a stored file |

The Word file of a template is the paid product, so its URL is sent only to the template's owner and admins (template lists and `templates/[id]`).

The file viewer shows PDFs and raster images inline. Everything else (SVG, HTML, Word, text) is sent as a download with `X-Content-Type-Options: nosniff`, so an uploaded file can't run scripts on our site.

## Removed in Phase 7

Routes with no callers, or only test scripts: `document-proxy`, `pdf/fetch`, `pdf/upload`, `convert-docx-to-html`, `convert-pdf-to-word`, `convert-word-to-pdf`, `edit-docx-template`, `generate-document`, `generate-personalized-document`, `save-template` (top level), `templates/preview`, `templates/preview-upload`, `templates/generate`, `templates/generate-fill`, `templates/user-download`, `admin/templates` (root), `admin/templates/dynamic` (root and `upload`), `wopi/files/[id]`, `extract-placeholders-range`, `extract-word-info`, `replace-placeholders`. Also `src/lib/pdfGenerator.ts` and the unused async parts of `renderPdfService`.
