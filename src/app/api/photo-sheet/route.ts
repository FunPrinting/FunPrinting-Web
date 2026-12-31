import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireUser } from '@/lib/authz';
import { uploadFile } from '@/lib/storage';
import { withRequestLogger } from '@/lib/logger';
import { checkRateLimit, photoSheetRateLimit } from '@/lib/ratelimit';
import { fetchTrustedFile, FileFetchError } from '@/lib/documents/fileUrls';
import { getProduct } from '@/lib/catalog';
import { PDF_MIME } from '@/lib/uploads/pageCount';
import { signUploadReceipt, verifyUploadReceipt } from '@/lib/uploads/receipt';
import { PhotoLayoutError, photoCell, PHOTO_SIZES_MM, type PhotoProductId } from '@/lib/photo/layout';
import { assertCropInside, checkImageCount, inspectImage, PhotoRenderError, renderPhotoSheet, type PhotoSource } from '@/lib/photo/render';
import { PHOTO_IMAGE_MIMES, PHOTO_MAX_SOURCE_BYTES, type PhotoSheetResponse } from '@/lib/photo/contract';

export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * POST /api/photo-sheet: builds a print-ready A4 PDF of passport photos, ID card copies or
 * mini prints from images the signed-in user uploaded. Contract: src/lib/photo/contract.ts.
 *
 * Trust: each image is named by its signed UploadReceipt, never by a URL from the body. The
 * receipt must be signed by us, belong to this user and be an image; the file is downloaded
 * only through fetchTrustedFile (storage-host allowlist, size cap).
 *
 * ID cards (Aadhaar, PAN, college IDs) are personal data:
 * - the source images and the generated sheet must stay private: only the receipt holder and
 *   the shop printing the order get the URLs; they are never shown on public pages or logged;
 * - generated sheets go to their own folder (ID_CARD_FOLDER) so they can be deleted on a
 *   schedule after the order is completed.
 * TODO(photo-cleanup): src/app/api/cron/cleanup-files/route.ts deletes files recorded in
 * GeneratedFile (template outputs today; see uploadGeneratedFile) for every provider, and
 * postpones those an open order uses. Record `id-card-sheets/` objects and the ID card source
 * uploads there too (a new `kind`) so they are deleted after their order is finished.
 */

const ID_CARD_FOLDER = 'id-card-sheets';
const PHOTO_FOLDER = 'photo-sheets';
const IMAGE_MIMES = new Set<string>(PHOTO_IMAGE_MIMES);

const cropSchema = z
  .object({
    x: z.number().int().min(0),
    y: z.number().int().min(0),
    width: z.number().int().min(1),
    height: z.number().int().min(1),
    rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  })
  .strict();

const bodySchema = z
  .object({
    product: z.enum(['passport_photo', 'id_card_copy', 'mini_prints']),
    perSheet: z.number().int().min(1).max(48),
    size: z.enum(['passport_35x45', 'square_51']).optional(),
    images: z
      .array(z.object({ receipt: z.string().min(10).max(4096), crop: cropSchema.optional() }).strict())
      .min(1)
      .max(6),
  })
  .strict();

const NAMES: Record<PhotoProductId, string> = { passport_photo: 'Passport photos', id_card_copy: 'ID card copy', mini_prints: 'Mini prints' };

const fail = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status });

/** perSheet must be one of the catalogue's choices for the product. */
function perSheetChoices(product: PhotoProductId): number[] {
  const opt = getProduct(product)?.options.find((o) => o.key === 'perSheet');
  return opt?.type === 'choice' ? opt.choices.map((c) => Number(c.value)) : [];
}

export async function POST(request: NextRequest) {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  const log = withRequestLogger(request, { userId: user.id });

  const limited = await checkRateLimit(photoSheetRateLimit, `photo-sheet:${user.email}`);
  if (limited) return limited;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ? `Invalid request: ${parsed.error.issues[0].path.join('.')} ${parsed.error.issues[0].message}` : 'Invalid request');
  const body = parsed.data;

  const choices = perSheetChoices(body.product);
  if (!choices.includes(body.perSheet)) return fail(`${NAMES[body.product]}: choose ${choices.join(', ')} per sheet`);
  if (body.size && body.product !== 'passport_photo') return fail('size is only for passport photos');
  try {
    checkImageCount(body.product, body.perSheet, body.images.length);
  } catch (error) {
    if (error instanceof PhotoRenderError) return fail(error.message);
    throw error;
  }

  // 1. Receipts: signed by us, this user's, an image, within the size limit
  const receipts = [];
  for (const [i, img] of body.images.entries()) {
    const check = verifyUploadReceipt(img.receipt, user.email);
    if (!check.ok) return fail(`Image ${i + 1}: ${check.error}`, check.error.includes('another user') ? 403 : 400);
    if (!IMAGE_MIMES.has(check.receipt.mime)) return fail(`Image ${i + 1}: "${check.receipt.name}" is not a photo. Upload a JPEG or PNG.`);
    if (check.receipt.size > PHOTO_MAX_SOURCE_BYTES) return fail(`Image ${i + 1}: photos must be under ${PHOTO_MAX_SOURCE_BYTES / 1024 / 1024} MB`, 413);
    receipts.push(check.receipt);
  }

  try {
    // 2. Download and check every image before rendering anything
    const aspect = (() => {
      const c = photoCell(body.product, { perSheet: body.perSheet, size: body.size });
      return c.width / c.height;
    })();
    const sources: PhotoSource[] = [];
    for (const [i, r] of receipts.entries()) {
      const { buffer } = await fetchTrustedFile(r.url, { maxBytes: PHOTO_MAX_SOURCE_BYTES });
      let info;
      try {
        info = await inspectImage(buffer);
        const crop = body.images[i].crop;
        if (crop) assertCropInside(crop, info, aspect);
      } catch (error) {
        if (error instanceof PhotoRenderError) return fail(`Image ${i + 1}: ${error.message}`, error.code === 'too_large' ? 413 : 400);
        throw error;
      }
      sources.push({ buffer, crop: body.images[i].crop });
    }

    // 3. Render one sheet; more sheets are ordered as copies
    const result = await renderPhotoSheet({ product: body.product, perSheet: body.perSheet, size: body.size, images: sources });

    // 4. Store with the order files (unguessable key) and sign a normal upload receipt
    const folder = body.product === 'id_card_copy' ? ID_CARD_FOLDER : PHOTO_FOLDER;
    const url = await uploadFile(result.pdf, folder, PDF_MIME);
    const sizeLabel = body.product === 'passport_photo' && body.size === 'square_51' ? ` ${PHOTO_SIZES_MM.square_51.width}x${PHOTO_SIZES_MM.square_51.height}mm` : '';
    const fileName = `${NAMES[body.product]}${sizeLabel} (${result.perSheet} per sheet).pdf`;
    const receipt = signUploadReceipt({
      url,
      printUrl: url,
      name: fileName,
      mime: PDF_MIME,
      size: result.pdf.length,
      pages: result.sheets,
      estimated: false,
      uid: user.email,
    });
    log.info({ product: body.product, perSheet: result.perSheet, images: sources.length, effectiveDpi: result.effectiveDpi }, 'photo sheet rendered');

    const response: PhotoSheetResponse = {
      success: true,
      receipt,
      pages: result.sheets,
      sheets: result.sheets,
      perSheet: result.perSheet,
      size: body.product === 'passport_photo' ? (body.size ?? 'passport_35x45') : undefined,
      fileName,
      preview: `data:${result.previewMime};base64,${result.preview.toString('base64')}`,
      effectiveDpi: result.effectiveDpi,
      warnings: result.warnings,
      options: { product: body.product, perSheet: result.perSheet, pageSize: 'A4', color: 'color', sided: 'single' },
    };
    return NextResponse.json(response, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof FileFetchError) return fail(error.message, error.status);
    if (error instanceof PhotoRenderError) return fail(error.message, error.code === 'too_large' ? 413 : 400);
    if (error instanceof PhotoLayoutError) return fail(error.message);
    log.error({ err: error, product: body.product }, 'photo sheet failed');
    return fail('We could not make the photo sheet. Please try again.', 500);
  }
}
