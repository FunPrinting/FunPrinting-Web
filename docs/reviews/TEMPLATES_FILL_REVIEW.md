# Review: filling a template and getting the document

Branch `review/tpl-b`. Scope: the fill page, the result ("loading") page, `generate-fill-pdf`,
`generation-status`, `download-filled`, the job store, the converters, the file-URL guard,
and the hand-over of the finished document to `/order`. `docxProcessor` internals and payments
belong to other reviewers; only how this flow calls them was checked.

Tests added: `src/app/api/templates/__tests__/fill.integration.test.ts` (9 tests, MongoDB in
memory; storage, converters, Redis and rate limits faked). Each "Fixed" row below had a test
that failed before the fix.

## Findings

| # | Severity | Where | Issue | Status |
|---|---|---|---|---|
| 1 | Medium | `src/app/api/templates/generate-fill-pdf/route.ts:55` | Private templates (`isPublic: false`) could be filled by any signed-in user who knew the id. `GET /api/templates/[id]` checks `canViewTemplate`, generate didn't. Ids are UUIDs, so this needs a leaked id. | Fixed: same `canViewTemplate` check, 404. Test "does not let another user fill a private template". |
| 2 | Medium | `generate-fill-pdf/route.ts:51`, `download-filled/route.ts:31` | Form data had no size limit on the free path (paid checkout caps it at 50 KB). A large body went through the DOCX filler, storage and up to five conversion services. | Fixed: `formDataTooLarge` (50 KB, `src/lib/documents/templates.ts`), 413. Tests "refuses oversized form data" (both routes). |
| 3 | Medium | `src/lib/jobStore.ts:53,65`, `generate-fill-pdf/route.ts:91` | `jobStore.set` swallowed Redis errors. During an outage generate answered 200 with a job id that was never saved, and the client then showed "expired". For a paid template the generation stayed counted. | Fixed: `get`/`set` throw `JobStoreError`; generate answers 503 and its existing catch gives the generation back. Test "fails the request instead of handing out a job id…". |
| 4 | Low | `generation-status/[jobId]/route.ts:45` (old 34) | `jobStore.get` swallowed errors, so the 503 branch could never run and an outage looked like "This job has expired". The 503 text also named `UPSTASH_REDIS` environment variables, and its `status: 'failed'` ended the client's polling on a short outage. | Fixed: real 503, neutral message, no `status`, so the client keeps polling. Test "reports a job store outage as 503…". |
| 5 | Low | `generation-status/[jobId]/route.ts:9,33` | A job cut off by the 300 s `maxDuration` (the provider chain can take about 8 minutes: 60+120+120+90+120 s timeouts) stayed "processing" for the 1 h TTL. The web page gives up after 4 min. Other clients (the app uses the same endpoint with a bearer token) would poll for an hour. | Fixed: after 6 min a processing job is reported as failed, with the Word URL. Test "reports a job stuck in processing…". |
| 6 | Low | `download-filled/route.ts:18` | No rate limit. Any signed-in user could have the server fill a document and store up to 20 MB in our storage on every call. | Fixed: `generationRateLimit` (same as generate). Test "is rate limited". |
| 7 | Low (a11y), the e2e failure | `src/app/templates/fill/[id]/loading/page.tsx:140,153,175,184,193` | The e2e "fill a free template…" never saw the "Your document is ready" heading. The page rendered that text, but `CardTitle` is a `<div>`, so the page had no heading at all: screen readers get no title for any state. After that the test also expected `/order$`, but the order page now adds `?step=1` (by design, it keeps the open step in the address). | Fixed: titles get `role="heading" aria-level={1}`; the test accepts `/order?…`. The shared `CardTitle` is unchanged. |
| 8 | Medium (business rule) | `loading/page.tsx:41,159`; `generation-status` response | `allowFreeDownload: false` only hides the download buttons. The PDF and Word URLs are still in the generate/status JSON (public storage URLs), and the order page needs the URL to fetch the file in the browser. | Not fixed. Enforcing it needs a design change: the server adds the file to the order or cart itself, or hands out short-lived signed URLs. |
| 9 | Low (privacy) | `src/lib/storage/*.ts` (`uploadFile`) | Filled documents hold personal details. They are stored as public files named `document_<timestamp>_<Math.random 9 chars>` and never deleted. `filled-documents/<jobId>` is a folder, not the name. | Resolved (`feat/template-policies`): 128-bit crypto names in all providers; filled files are recorded in `GeneratedFile` and deleted after 24 h by the daily `cleanup-files` cron (postponed while an open order uses them). See `docs/TEMPLATES.md`. |
| 10 | Low | `src/lib/documents/convert.ts:57-65` | The `render` provider uploads the DOCX to `conversion-input/` and never deletes it. | Resolved (`feat/template-policies`): deleted right after the conversion (finally), with a 1 h `GeneratedFile` record as fallback. |
| 11 | Low | `download-filled/route.ts:34` | `fileUrl` can be any file on our storage (the SSRF guard holds), so whoever knows a paid template's `wordUrl` can fill it for free. `wordUrl` is only returned to the owner or an admin (`GET /api/templates/[id]`), and the raw file is public anyway. | Not fixed; low risk. A stricter version would accept only the caller's own uploads or a template id. |
| 12 | Low | `src/lib/docxProcessor.ts` `sanitizeFormValue` | Strips C0 control characters only. Lone surrogates and U+FFFE/U+FFFF are invalid in XML 1.0 and can make the DOCX unreadable (for that user's own document only). | For the docxProcessor reviewer. |
| 13 | Info | `src/lib/payments/templateCheckout.ts` | Checkout doesn't check template visibility, so a private paid template could be bought by id. Generate now refuses it (#1). | Resolved (`feat/template-policies`): checkout and `checkTemplateAccess` answer 404 for someone else's private template. |
| 14 | Info | `generate-fill-pdf/route.ts`, `src/lib/ratelimit.ts` | Rate limits use the IP (`x-forwarded-for`, set by Vercel) and fail open when Redis is down. The per-user limit for paid templates is the 5 generations per purchase. | As intended; noted. |

## Checked and fine

- Paid access: `checkTemplateAccess` runs on the server, ignores client flags, and matches
  `paymentRef` to the caller's email and paid status. The increment is atomic
  (`findOneAndUpdate`, `$lt: 5`), the form data comes from the checkout record, and a failed
  attempt gives the generation back. A 402 test confirms that nothing is uploaded.
- Job IDOR: jobs carry `userId`, status checks it and answers 404 to anyone else or a
  signed-out caller (tested). Job ids are UUID v4, validated by regex.
- SSRF: `fetchTrustedFile` allows https only, our storage hosts and paths, manual redirects to
  allowed hosts only (at most 3), a byte cap and a timeout. Converter download URLs are checked
  against the provider's own domain.
- XML escaping of values (`&`, `<`, `>`, quotes) and newlines to `<w:br/>` (tested through the
  route).
- LibreOffice: `execFile` without a shell, a per-run temp profile, a timeout, and `finally`
  cleanup. All HTTP converters have timeouts, no retry loops, and keys in headers, not URLs or
  logs.
- Job state lives in Upstash Redis (1 h TTL), not in memory, so it survives across serverless
  instances. The conversion runs in `after()`.
- Polling ends: on completed, failed, 400/401/404, or after 4 min. A refresh resumes from
  `?jobId=` (e2e verified). One generate request per visit.
- Hand-over to `/order`: the finished URL goes through sessionStorage, is fetched in the
  browser, and is added through the normal upload path, so the order is priced and validated
  like any upload.

## Results

- `npx tsc --noEmit`: clean. `npm run lint`: 0 errors (20 warnings, all from before this
  review).
- `env -i … npx vitest run`: 81 files, 915 tests passed.
- `npx playwright test e2e/templates.spec.ts`: 5 passed. Run against `next dev` with webpack on
  :3100 (Turbopack can't follow the symlinked node_modules) and a local mongod. The config's
  `npm run start` path was not used, because it needs a production build.
