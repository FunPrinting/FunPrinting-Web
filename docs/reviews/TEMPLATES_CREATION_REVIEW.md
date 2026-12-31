# Review: template creation, editing, storage and access control

Branch `review/tpl-a`, base `02426e6`. Line numbers in "Where" refer to the base commit.

Scope: `src/models/DynamicTemplate.ts`, `src/lib/templateAuth.ts`, `src/lib/templates.ts`,
`src/lib/documents/templates.ts`, `src/lib/templateBorders.ts`, `src/lib/docxProcessor.ts`,
`src/app/api/templates/{create,[id],[id]/update-file,route}.ts`, `src/app/api/parse-docx-structure/route.ts`,
`src/app/api/admin/templates/all/route.ts`, the create/edit/browse/admin template pages and `TemplateCard`.

Every fixed item has a test that failed before the fix:

- `src/app/api/templates/__tests__/templates.integration.test.ts` is new. It uses mongodb-memory-server and mocks next-auth, storage, file fetching and the rate limiter.
- `src/lib/__tests__/docxProcessor.test.ts` gained three cases.

## Fixed

| # | Severity | Where | Problem | Test |
|---|---|---|---|---|
| 1 | Critical | `api/templates/[id]/route.ts:62` | GET hid `wordUrl` from non-owners but always returned `pdfUrl`. The create page sets `pdfUrl` to the uploaded `.docx` (`templates/create/page.tsx:162`), so it is the same Word file as `wordUrl`. Anyone, signed out too, could download a paid template, or fill it for free through `/api/templates/download-filled`, which accepts any storage URL (see open item A). Now `pdfUrl` is owner/admin-only. No client reads `pdfUrl` from this endpoint. | `does not give the original Word file (pdfUrl) of a paid public template to other users` |
| 2 | High | `lib/docxProcessor.ts:180-190, 231-242` | Zip bomb. PizZip inflates each XML part fully with no limit, and only compares the header size *after* inflating. A 20 MB upload can expand to gigabytes and crash the process. This affects create, update-file, extract-placeholders, download-filled and generate-fill-pdf. Each story part is now test-inflated with `zlib.inflateRawSync({ maxOutputLength: 30 MB })` first, and the declared size is also checked. | `refuses a zip bomb: XML that expands far beyond any real document`, `refuses a zip bomb whose header understates the expanded size` |
| 3 | Medium | `api/templates/create/route.ts:147-158` | If the uploaded file could not be fetched, was from an untrusted host, or was not a `.docx`, the error was swallowed. The route then generated a blank document from `wordContent` (`{paragraphs:[],tables:[]}` from the UI) and reported success, so the user's upload was silently replaced by an empty template. It now returns 400 (or the fetch error's status) and stores nothing. A `.docx` is checked by magic bytes and by parsing `word/document.xml`. | `fails instead of silently saving an empty generated document when the uploaded file is unusable` |
| 4 | Medium | `api/templates/create/route.ts:61-90`, `[id]/route.ts:151-159` | Paid price only had to be `> 0`. Prices such as `0.004` round to 0 paise (`rupeesToPaise`), so the template is listed as paid but checkout can never charge it. Both routes now require ₹1 to ₹10,000. | `rejects a paid price below ₹1 (it rounds to 0 paise and cannot be charged)`, `PUT … rejects a price below ₹1` |
| 5 | Medium | `api/templates/create/route.ts:112-115, 247` | `placeholders` from the client went unvalidated into `generateFormSchema` and the DB. Non-strings caused a 500, and arrays of any size or length were stored. Now validated with zod (`placeholdersSchema` in `lib/documents/templates.ts`): trimmed strings of 1-100 characters without braces, at most 200, deduplicated. | `rejects placeholders that are not short strings` |
| 6 | Medium | `api/templates/[id]/route.ts:175-176` | PUT assigned `placeholders` and `formSchema` from the body directly. `formSchema` is `Mixed`, so the owner could store any data. Both are now validated (`formSchemaSchema`: `key`, `type`, `label`, `required`, `placeholder`, `defaultPlaceholder`; unknown keys are dropped). | `rejects malformed placeholders and formSchema instead of storing them` |
| 7 | Medium | `create/route.ts`, `[id]/update-file/route.ts` | No rate limit, although each call downloads, parses and uploads up to 20 MB. Both now use `generationRateLimit` per user. | `is rate limited` (create and update-file) |
| 8 | Medium | `lib/docxProcessor.ts:192, 243` | Paragraphs were matched with a lazy `<w:p>…</w:p>` regex. A text box is a paragraph nested inside another, so the match ended at the inner `</w:p>`, and placeholders later in the outer paragraph were neither listed as fields nor filled. Text is now processed in segments between paragraph tags. This also removes the quadratic rescan on unclosed `<w:p>`. | `handles placeholders after a text box nested inside the same paragraph` |
| 9 | Low | `api/templates/create/route.ts:167, 189, 286` | `wordContent` was unvalidated: a wrong shape caused a 500, and any data was stored in a `Mixed` field. It is now validated (`wordContentSchema`) with size caps. | `returns 400 (not 500) when wordContent has the wrong shape and no file is given` |
| 10 | Low | `api/templates/create/route.ts:281` | `description` had no type or length check on create, while PUT limits it to 500 characters. Now both routes check it the same way. | `rejects a description over 500 characters, like the edit route` |
| 11 | Low | `lib/docxProcessor.ts:274` | `generateFormSchema` built a plain object, so a field named `__proto__` set the prototype and disappeared from `formSchema`. It now uses `Object.create(null)`. | `keeps a "__proto__" placeholder in the form schema` |
| 12 | Low | `api/templates/[id]/update-file/route.ts:98, 154` | A corrupt `.docx` gave a 500 with `error.message` in `details`. It now returns 400 with a plain message, and 500s carry no details. | `does not leak internal error messages` |

## Not fixed (open)

| # | Severity | Where | Problem | Why not fixed / suggestion |
|---|---|---|---|---|
| A | High | `api/templates/download-filled/route.ts` (outside scope) | Any signed-in user can fill any `fileUrl` from our storage, with no template or payment check. Any leaked Word URL (old `pdfUrl` responses, an owner sharing a link, browser history) therefore bypasses payment. The filled file is also uploaded to public storage. | Outside my files. Accept only a file the caller uploaded as a draft (signed receipt, as `/api/upload-file` does), or a `templateId` the caller owns. Storage URLs of paid Word files are public Cloudinary/R2 URLs. Consider private/authenticated delivery. |
| B | Medium | `create/route.ts:64`, `[id]/route.ts:177` | A creator can make a template public instantly: there is no approval or moderation (the model has no `isApproved`). Anyone can publish arbitrary names, descriptions and documents to the public gallery. | Decided (`feat/template-policies`): no approval step, by design. Documented in `docs/TEMPLATES.md`. The admin page can unpublish or delete. |
| C | Low | `[id]/route.ts:258`, `update-file/route.ts:112` | DELETE removes only the DB row. update-file replaces `wordUrl` but leaves the old file and leaves `pdfUrl` pointing at the old upload. Files are orphaned in storage. | Needs storage `deleteFile` with the right identifier per provider. Low risk now that `pdfUrl` is owner-only. |
| D | Low | `create/route.ts:299-301`, model `:152-167` | `creatorUpiId` and `creatorBankDetails` (account number) are copied into every template at creation and never updated or read. This duplicates financial PII. No route I read returns them (all use `select`). | Stop writing them, and unset them in a migration. Not changed, because payouts code outside scope may rely on them in future. |
| E | Low | `lib/docxProcessor.ts:86, 245` | `<w:t(?:\s+[^>]*)?>` also matches self-closing `<w:t/>` and spans into the next run. I checked: the output stays well-formed (markup is copied through) and the placeholder is still filled. | Not a corruption today, so not changed. |
| F | Low | `lib/docxProcessor.ts:237` vs `:196` vs `templates/create/page.tsx:32` | Placeholder name rules differ. Extraction allows `[A-Za-z][A-Za-z0-9_\s]*`, filling allows `[^{}]+`, and the UI allows `[\w][\w .-]{0,59}`. `{{Roll-No}}` is not auto-detected but is filled once added by hand. Names containing `&`, `<` or `>` never match, because matching runs on escaped XML text. | Behaviour change for creators. Align the rules in a follow-up. |
| G | Low | `templates/edit/[id]/page.tsx:48-55` | The edit page loads any template the user can *view* (public ones of other users) and shows the form. Saving then fails with 403. | UX only. The server enforces ownership. Could check `wordUrl` presence (owner-only) before rendering. |
| H | Low | `create/route.ts:61-67` | `isPaid` and `isPublic` are coerced with `!!`, so the string `"false"` counts as true. | The UI sends booleans. Could use `=== true`. |
| I | Low | `create/route.ts:274-311`, `update-file/route.ts:106-135` | Verbose `console.log` of placeholders and URLs, plus a redundant re-read after `save()`. | Noise, not a bug. |
| J | Low | `api/templates/route.ts:23-32` | The public listing has no pagination and aggregates all template payments on every request. | Performance, not correctness. |
| K | Info | `lib/templateAuth.ts:31-34`, `:117-137` | Ownership falls back to `createdByEmail`. Account deletion removes user templates (`accountDeletion.ts:302`), so a re-registered email cannot inherit them. `isAdminUser` reads only the web session, while GET also accepts the app token, so admins on the app are treated as normal users there. | No security impact. |

## Checked and found fine

- XML escaping of filled values (`&<>"'`, control characters stripped, newlines turned into `<w:br/>`).
- No XML parser is used, so XXE does not apply.
- Storage paths use the server-generated uuid or the id of an existing template that passed the ownership check. There is no `public_id` injection.
- Server downloads are limited to our storage by `fetchTrustedFile` (SSRF).
- The public listing and the admin listing select only card fields. The admin listing is behind `requireAdmin`.
- Edit, delete and update-file all check ownership or admin before acting.
- `templateBorders.cleanBorder` allow-lists CSS values.
- `parse-docx-structure` is rate limited, size-capped and checks magic bytes.

## Results

- `npx tsc --noEmit`: clean.
- `npm run lint`: 0 errors. The 20 warnings are in files not touched here.
- `env -i PATH="$PATH" HOME="$HOME" npx vitest run`: 81 files, 922 tests, all passed.
