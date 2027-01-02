# Templates: rules

How templates are published, sold and used, and how long the documents made from them are kept.
Code paths are given so the rule can be checked.

## Publishing

There is no approval step. A creator who marks a template public (`isPublic: true`) puts it in the
public gallery at once (`api/templates/create`, `PUT api/templates/[id]`). Admins can unpublish or
delete any template on the admin templates page. This is a deliberate product decision.

## Pricing

- A template is free, or paid at ₹1 to ₹10,000 (`isPaid`, `price` in rupees; checked on create and edit).
- The buyer pays the price plus the 3% processing fee. The price comes from the template, never from
  the browser (`src/lib/payments/templateCheckout.ts`).
- The creator earns `price × (100 − commission)%` (commission in Pricing settings, default 20%),
  recorded as a `CreatorEarning` (amount in rupees) when the payment is fulfilled.
- One purchase covers up to 5 document creations, with the form data stored at checkout
  (`src/lib/payments/templateAccess.ts`).

## Creators use their own templates free

The creator of a template (matched by `createdByUserId`, or by email in `createdByEmail`/`createdBy`,
case-insensitive) and admins fill any template without paying (`checkTemplateAccess`, helper
`isTemplateCreator` in `src/lib/templateAuth.ts`). No payment and no creator earning is created.

- Checkout by the creator is refused: 409, `code: "own_template"`, "You made this template, so you
  can use it free." Admins may still buy (useful to test payments), though they don't need to.
- `GET /api/templates/[id]` returns `isOwner: true` for the creator or an admin. The fill page then
  skips the payment step and shows "Free for you as the creator".

## Private templates

A private template (`isPublic: false`) can only be viewed, filled or bought by its creator or an
admin (`canUseTemplate` / `canViewTemplate`). Everyone else gets 404 "Template not found" from the
template GET, generation and checkout, so its existence is not revealed.

## Refunds

Handled in `applyRefundProcessed` (`src/lib/payments/refunds.ts`), once per Razorpay refund id.

- Full refund (the refunded amount reaches the template price): the buyer loses access, and a
  `pending` or `failed` creator earning is cancelled.
- Partial refund: the buyer keeps access. A `pending` or `failed` earning becomes
  `originalAmount × (1 − amountRefunded / amountPaid)`, computed in paise and rounded. The amount
  before the first partial refund is saved in `originalAmount`, so later partial refunds and webhook
  retries compute from it and give the same result. The amount only ever goes down.
- Earning already `processing` or `paid`: it is not changed. The payment is flagged for review
  (`needsReview`, shown in admin) with the amount to recover from the creator.

Example: price ₹49, paid ₹50.47 (5047 paise), creator share ₹39.20. A refund of ₹10 leaves
`round(3920 × 4047 / 5047) = 3143` paise, so the earning becomes ₹31.43.

## File retention

Filled documents hold the customer's personal details.

- Every stored object is named `document_<32 random hex characters>` (128 random bits from
  `crypto`), in all storage providers (`src/lib/storage/utils.ts` `randomObjectName`).
- Each file the template pipeline stores is recorded in `GeneratedFile`
  (`src/lib/documents/generatedFiles.ts`):
  - filled Word and PDF documents (`generate-fill-pdf`, `download-filled`): deleted after 24 hours;
  - the copy uploaded for the Render converter (`conversion-input/`): deleted as soon as the
    conversion ends, with a 1-hour record as the fallback.
- `GET /api/cron/cleanup-files` (daily at 21:30 UTC = 03:00 IST, `vercel.json`; needs
  `Authorization: Bearer $CRON_SECRET`, which Vercel Cron sends) deletes expired files from the
  provider they were uploaded to. A file still listed on an order that isn't finished (status other
  than delivered, completed, cancelled or refunded) is postponed by a day. A failed delete is retried
  on the next run.
- Template source files (`templates/word/<id>`) and order uploads are never touched by this job.
- Files stored before this change have no record and are not deleted by the job. Remove old
  `filled-documents/` and `conversion-input/` objects once by hand.

Public wording (privacy page and account deletion page): "Documents made from templates are deleted
automatically about a day after they are made, or after your print order is finished."
## Engines
A template is filled by one of two engines (`DynamicTemplate.engine`, `src/lib/templateEngines`).
Templates saved before engines existed are `classic`.
- **Standard** (`classic`): `{{Name}}` fields only. The original pipeline in `src/lib/docxProcessor.ts`,
  unchanged. Stray braces (`{{Name` without `}}`, code) are left as text.
- **Advanced** (`docxtemplater`): the free, MIT-licensed docxtemplater core (no paid modules) with `{{ }}`
  delimiters. Adds lists and yes/no parts. It uses the same file checks as Standard (zip-bomb cap, .doc,
  password-protected and damaged files, .docm/.dotx made plain, characters XML forbids removed), the same
  field names (any script, spaces), and the same key matching (case and spaces/underscores ignored).
  A missing value is blank. Tags that don't fit together are refused with a list of problems (400).
On upload, `detectEngine` suggests Advanced when the document has `{{#`, `{{/` or `{{^`, else Standard.
The create page preselects the suggestion; switching re-reads the fields
(`POST /api/extract-placeholders { fileUrl, engine }` → `{ engine, suggestedEngine, fields }`).
Changing the engine on the edit page re-checks the stored file and is refused if its tags don't fit.

### Tag syntax (Advanced)
| What | Write in Word | Form field |
|---|---|---|
| Field | `{{Full Name}}`, `{{पूरा नाम}}` | text |
| List: repeat a table row | one row: `{{#Experiments}}{{No}}` in the first cell, `{{Title}}{{/Experiments}}` in the last | list with columns No, Title |
| List: repeat paragraphs | `{{#Items}}` / `- {{Item}}` / `{{/Items}}` on three lines (the tag-only lines disappear) | list |
| Nested list | `{{#Units}}Unit {{Unit}}{{#Topics}} {{Topic}}{{/Topics}}{{/Units}}` | list with a list column |
| Yes/no part | `{{#Girls}}Girls’ hostel{{/Girls}}{{^Girls}}Boys’ hostel{{/Girls}}` | yes/no switch |
A `{{#X}}…{{/X}}` part holding fields is a list, unless `{{^X}}` is also used: then it is yes/no and its
fields are ordinary fields. A field of the form used inside a list (e.g. `{{College}}`) is filled from
the form. `{{@raw}}` tags are refused.

## Field types
`DynamicTemplate.fields`: `[{ name, label, type, required, help?, pattern?, options?, fields? }]`
(`src/lib/templateFields.ts`). Older templates have only `formSchema`/`placeholders`; their fields are
derived from those (`fieldsOf`), and `placeholders`/`formSchema` are still written for older readers.
| Type | Fill page | Value sent | In the document |
|---|---|---|---|
| `text` | input | string | as typed |
| `longtext` | textarea | string | line breaks kept |
| `date` | date picker | `YYYY-MM-DD` | `DD/MM/YYYY` |
| `number` | number input | digits | as typed |
| `dropdown` | select | one of `options` | as chosen |
| `yesno` | switch | `true`/`false` | Standard: "Yes"/"No"; Advanced: shows/hides the part |
| `list` | rows with Add row / Remove, 1 to 50 rows | array of `{ column: value }` | Advanced only |
| `photo` | photo upload | URL from `POST /api/templates/upload-photo` | the placeholder picture |
Extraction gives defaults (text, required; yes/no optional; lists with their columns; photos). Creators
edit label, type (text kinds only: lists, yes/no and photos come from the document), required, help,
format (a regular expression the whole value must match) and dropdown choices on the create and edit
pages. The server checks the form data against the fields in `generate-fill-pdf` and at paid checkout
(types, required, pattern, options, at most 50 list rows of plain values, photos only from our storage,
the 50 KB cap), answering 400 with `problems`. The creator's sample download is lenient: values that
don't fit are left out.

## Photo placeholders
1. In Word, insert any picture where the photo goes, sized and shaped as the photo should be.
2. Right-click it > View Alt Text (or Format Picture > Alt Text) and type `{{Photo}}` (any field name).
3. Upload the template: a `photo` field appears. Works with both engines.
The customer uploads a JPEG or PNG (checked by its first bytes, at most 5 MB, deleted after 24 hours
like filled documents). Filling points the picture at the photo (a new `word/media/fp_photo_N` part) and
crops its centre to the placeholder's shape with DrawingML `a:srcRect`; the image is not re-encoded.
Other pictures are untouched. Only DrawingML pictures (Word 2007+) are found, not old VML images.

## Versions
`TemplateVersion { templateId, n, fileUrl, engine, fields, createdAt }` (`src/lib/templateVersions.ts`).
- Creating a template makes version 1. Replacing the file (`update-file`) or changing the engine or the
  fields (`PUT api/templates/[id]`) makes version n+1 (`DynamicTemplate.currentVersion`).
- Paid checkout stores `template.versionN` on the Payment. Generating for that purchase uses that
  version's file, engine and fields, so a creator's later change doesn't alter what was bought. Free
  generation (and the creator) uses the current version.
- The edit page lists the versions (number, engine, date).
- No migration: a template without stored versions acts as version 1 from its current fields. On its
  first change, that state is saved as version 1 before version 2 is written. Purchases made before
  versions have no `versionN` and get the current version.
- Old version files stay in storage (each upload has a new random name).
