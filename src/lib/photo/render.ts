import 'server-only';
import sharp from 'sharp';
import { PDFDocument, rgb } from 'pdf-lib';
import { PAGE_SIZES } from '@/lib/uploads/printReady';
import { PHOTO_MAX_SOURCE_PIXELS, type CropBox, type CropRotation } from './contract';
import { A4, layoutPhotoSheet, mmToPt, mmToPx, photoCell, TARGET_DPI, type PassportSize, type PhotoProductId, type SheetLayout } from './layout';

/**
 * Print-ready photo sheets (passport photos, ID card copies, mini prints), built on the server.
 *
 * For each source image: apply the camera's EXIF orientation, then the customer's 90° rotation,
 * then cut out the crop box, then resize to the photo's size at 300 DPI. A photo is never
 * enlarged: when the crop has fewer pixels than 300 DPI needs, it is embedded at its own
 * resolution and the sheet reports the lower effectiveDpi (and 'low_resolution' under 250).
 * Images are re-encoded as JPEG, so EXIF (GPS, camera serials) is not carried into the PDF.
 *
 * The PDF page is exactly A4 (595.28 × 841.89 pt). Each photo is drawn at its size in mm
 * converted to points, so printing at "Actual size" / 100 % gives true 35 × 45 mm photos.
 */

export type Rotation = CropRotation;
/**
 * CropBox: a crop in SOURCE pixels, measured on the image after EXIF orientation and after
 * `rotate` (clockwise) have been applied, i.e. exactly the picture the customer saw in the cropper.
 */
export type { CropBox };

export interface PhotoSource {
  buffer: Buffer;
  /** Defaults to the largest centred box with the photo's aspect ratio. */
  crop?: CropBox;
}

export interface RenderRequest {
  product: PhotoProductId;
  perSheet: number;
  /** Total photos / card copies / prints; defaults to perSheet (one sheet). */
  count?: number;
  size?: PassportSize;
  /**
   * passport_photo: exactly 1. id_card_copy: [front] or [front, back].
   * mini_prints: 1..perSheet, repeated in order to fill the sheet.
   */
  images: PhotoSource[];
}

export type PhotoWarning = 'low_resolution';

export interface RenderResult {
  pdf: Buffer;
  /** JPEG of the first sheet, PREVIEW_WIDTH px wide. */
  preview: Buffer;
  previewMime: 'image/jpeg';
  sheets: number;
  perSheet: number;
  /** Lowest resolution of any photo on the sheet, in dots per inch (at most 300). */
  effectiveDpi: number;
  warnings: PhotoWarning[];
  layout: SheetLayout;
}

export const MAX_SOURCE_PIXELS = PHOTO_MAX_SOURCE_PIXELS;
export const LOW_DPI = 250;
export const PREVIEW_WIDTH = 800;
/** Crops whose aspect ratio is further than this from the photo's are refused. */
export const ASPECT_TOLERANCE = 0.05;

export class PhotoRenderError extends Error {
  constructor(
    message: string,
    readonly code: 'not_image' | 'too_large' | 'bad_crop' | 'bad_request'
  ) {
    super(message);
    this.name = 'PhotoRenderError';
  }
}

const ROTATIONS: readonly number[] = [0, 90, 180, 270];
export function isRotation(v: unknown): v is Rotation {
  return typeof v === 'number' && ROTATIONS.includes(v);
}

const SUPPORTED_FORMATS = new Set(['jpeg', 'png', 'webp', 'tiff', 'gif', 'heif', 'avif']);

export interface ImageInfo {
  /** Width and height after EXIF orientation (what a browser shows). */
  width: number;
  height: number;
  format: string;
}

/** Reads an image's displayed size; refuses non-images, SVG and images over 25 MP. */
export async function inspectImage(buffer: Buffer): Promise<ImageInfo> {
  let meta: sharp.Metadata;
  try {
    meta = await sharp(buffer, { limitInputPixels: false }).metadata();
  } catch {
    throw new PhotoRenderError('This file is not an image we can read', 'not_image');
  }
  if (!meta.format || !SUPPORTED_FORMATS.has(meta.format) || !meta.width || !meta.height) {
    throw new PhotoRenderError('Use a JPEG, PNG, WebP, HEIC or TIFF photo', 'not_image');
  }
  const rawH = meta.pageHeight && meta.pages && meta.pages > 1 ? meta.pageHeight : meta.height;
  if (meta.width * rawH > MAX_SOURCE_PIXELS) {
    throw new PhotoRenderError(`The photo is larger than ${MAX_SOURCE_PIXELS / 1_000_000} megapixels`, 'too_large');
  }
  // EXIF orientations 5-8 swap width and height
  const swap = (meta.orientation ?? 1) >= 5;
  return { width: swap ? rawH : meta.width, height: swap ? meta.width : rawH, format: meta.format };
}

/** Size of the image after the customer's rotation. */
export function rotatedSize(info: { width: number; height: number }, rotate: Rotation) {
  return rotate === 90 || rotate === 270 ? { width: info.height, height: info.width } : { width: info.width, height: info.height };
}

/** The largest centred crop with this aspect ratio (width / height). */
export function defaultCrop(info: { width: number; height: number }, aspect: number, rotate: Rotation = 0): CropBox {
  const { width, height } = rotatedSize(info, rotate);
  let w = width;
  let h = Math.round(w / aspect);
  if (h > height) {
    h = height;
    w = Math.round(h * aspect);
  }
  w = Math.max(1, Math.min(w, width));
  h = Math.max(1, Math.min(h, height));
  return { x: Math.floor((width - w) / 2), y: Math.floor((height - h) / 2), width: w, height: h, rotate };
}

/** Throws PhotoRenderError('bad_crop') unless the crop is whole pixels inside the image with the right shape. */
export function assertCropInside(crop: CropBox, info: { width: number; height: number }, aspect?: number) {
  if (!isRotation(crop.rotate)) throw new PhotoRenderError('Rotation must be 0, 90, 180 or 270', 'bad_crop');
  const { width, height } = rotatedSize(info, crop.rotate);
  const ints = [crop.x, crop.y, crop.width, crop.height].every((n) => Number.isInteger(n));
  if (!ints || crop.x < 0 || crop.y < 0 || crop.width < 1 || crop.height < 1 || crop.x + crop.width > width || crop.y + crop.height > height) {
    throw new PhotoRenderError(`The crop must be inside the ${width} × ${height} px image`, 'bad_crop');
  }
  if (aspect !== undefined && Math.abs(crop.width / crop.height / aspect - 1) > ASPECT_TOLERANCE) {
    throw new PhotoRenderError('The crop does not have the shape of the photo', 'bad_crop');
  }
}

/** Images the product needs, by slot. Throws PhotoRenderError('bad_request') for the wrong number. */
export function checkImageCount(product: PhotoProductId, perSheet: number, n: number) {
  if (product === 'passport_photo' && n !== 1) throw new PhotoRenderError('Passport photos need exactly 1 photo', 'bad_request');
  if (product === 'id_card_copy' && n !== 1 && n !== 2) throw new PhotoRenderError('An ID card copy needs the front, and optionally the back', 'bad_request');
  if (product === 'mini_prints' && (n < 1 || n > perSheet)) throw new PhotoRenderError(`Mini prints need 1 to ${perSheet} photos`, 'bad_request');
}

interface Prepared {
  jpeg: Buffer;
  dpi: number;
}

async function prepare(source: PhotoSource, cell: { width: number; height: number }): Promise<Prepared> {
  const info = await inspectImage(source.buffer);
  const aspect = cell.width / cell.height;
  const crop = source.crop ?? defaultCrop(info, aspect);
  assertCropInside(crop, info, aspect);
  // Resolution of this crop at the photo's printed size; never enlarged past it
  const dpi = Math.min(crop.width / (cell.width / 25.4), crop.height / (cell.height / 25.4));
  const outDpi = Math.min(TARGET_DPI, dpi);
  const outW = Math.max(1, Math.min(crop.width, Math.round((cell.width * outDpi) / 25.4)));
  const outH = Math.max(1, Math.min(crop.height, Math.round((cell.height * outDpi) / 25.4)));
  const jpeg = await sharp(source.buffer, { autoOrient: true, limitInputPixels: MAX_SOURCE_PIXELS })
    .rotate(crop.rotate)
    .extract({ left: crop.x, top: crop.y, width: crop.width, height: crop.height })
    .resize(outW, outH, { fit: 'cover', position: 'centre', kernel: 'lanczos3' })
    .flatten({ background: '#ffffff' })
    .toColorspace('srgb')
    .jpeg({ quality: 92, chromaSubsampling: '4:4:4', mozjpeg: true })
    .toBuffer();
  return { jpeg, dpi };
}

/** Source image for a placement slot. */
function imageIndex(product: PhotoProductId, slot: number, n: number) {
  if (product === 'passport_photo') return 0;
  if (product === 'id_card_copy') return slot;
  return slot % n;
}

async function renderPreview(layout: SheetLayout, prepared: Prepared[], product: PhotoProductId, n: number): Promise<Buffer> {
  const scale = PREVIEW_WIDTH / layout.paper.width; // px per mm
  const height = Math.round(layout.paper.height * scale);
  const sheet = layout.sheets[0];
  const cellW = Math.max(1, Math.round(layout.cell.width * scale));
  const cellH = Math.max(1, Math.round(layout.cell.height * scale));
  const thumbs = await Promise.all(prepared.map((p) => sharp(p.jpeg).resize(cellW, cellH, { fit: 'fill' }).toBuffer()));
  const lines = sheet.cutMarks
    .map((m) => `<line x1="${(m.x1 * scale).toFixed(1)}" y1="${(m.y1 * scale).toFixed(1)}" x2="${(m.x2 * scale).toFixed(1)}" y2="${(m.y2 * scale).toFixed(1)}"/>`)
    .join('');
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${PREVIEW_WIDTH}" height="${height}"><g stroke="#666" stroke-width="1">${lines}</g></svg>`);
  return sharp({ create: { width: PREVIEW_WIDTH, height, channels: 3, background: '#ffffff' } })
    .composite([
      ...sheet.placements.map((p) => ({ input: thumbs[imageIndex(product, p.slot, n)], left: Math.round(p.x * scale), top: Math.round(p.y * scale) })),
      { input: svg, left: 0, top: 0 },
    ])
    .jpeg({ quality: 80 })
    .toBuffer();
}

export async function renderPhotoSheet(req: RenderRequest): Promise<RenderResult> {
  checkImageCount(req.product, req.perSheet, req.images.length);
  const layout = layoutPhotoSheet({
    product: req.product,
    perSheet: req.perSheet,
    count: req.count,
    size: req.size,
    sides: req.product === 'id_card_copy' ? (req.images.length as 1 | 2) : undefined,
    paper: A4,
  });
  const cell = req.product === 'mini_prints' ? layout.cell : photoCell(req.product, { size: req.size });
  const prepared: Prepared[] = [];
  for (const image of req.images) prepared.push(await prepare(image, cell)); // one at a time: bounded memory

  const doc = await PDFDocument.create();
  doc.setProducer('FunPrinting');
  doc.setCreator('FunPrinting photo sheets');
  const embedded = await Promise.all(prepared.map((p) => doc.embedJpg(p.jpeg)));
  const [pw, ph] = PAGE_SIZES.A4;
  for (const sheet of layout.sheets) {
    const page = doc.addPage([pw, ph]);
    for (const p of sheet.placements) {
      page.drawImage(embedded[imageIndex(req.product, p.slot, prepared.length)], {
        x: mmToPt(p.x),
        y: ph - mmToPt(p.y + p.h),
        width: mmToPt(p.w),
        height: mmToPt(p.h),
      });
    }
    for (const m of sheet.cutMarks) {
      page.drawLine({ start: { x: mmToPt(m.x1), y: ph - mmToPt(m.y1) }, end: { x: mmToPt(m.x2), y: ph - mmToPt(m.y2) }, thickness: 0.25, color: rgb(0.4, 0.4, 0.4) });
    }
  }
  const pdf = Buffer.from(await doc.save({ useObjectStreams: true }));
  const preview = await renderPreview(layout, prepared, req.product, prepared.length);
  const effectiveDpi = Math.floor(Math.min(TARGET_DPI, ...prepared.map((p) => p.dpi)));
  return {
    pdf,
    preview,
    previewMime: 'image/jpeg',
    sheets: layout.sheets.length,
    perSheet: layout.perSheet,
    effectiveDpi,
    warnings: effectiveDpi < LOW_DPI ? ['low_resolution'] : [],
    layout,
  };
}

/** Target pixel size of one photo at 300 DPI (for clients that want to warn before uploading). */
export const targetPixels = (cell: { width: number; height: number }) => ({ width: mmToPx(cell.width), height: mmToPx(cell.height) });
