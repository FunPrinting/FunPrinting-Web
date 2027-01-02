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
