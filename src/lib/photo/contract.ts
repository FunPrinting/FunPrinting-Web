/**
 * The POST /api/photo-sheet contract, shared by the website (PhotoSheetBuilder), the chat
 * ordering flow and the customer app. Types only plus constants: safe in the browser.
 *
 * Request (JSON, signed-in user):
 *   {
 *     product: 'passport_photo' | 'id_card_copy' | 'mini_prints',
 *     perSheet: number,               // a catalogue choice: passport 4|6|8, ID card 1|2|4, mini 2|4|6
 *     size?: 'passport_35x45' | 'square_51',   // passport only, default passport_35x45
 *     images: [{ receipt: string, crop?: CropBox }]
 *       // receipt: the UploadReceipt from /api/upload-finalize or /api/upload-file for an image
 *       //          the same user uploaded (JPEG, PNG, WebP, HEIC, TIFF; ≤ 20 MB, ≤ 25 MP)
 *       // passport: exactly 1; ID card: [front] or [front, back]; mini prints: 1..perSheet
 *       // crop: source pixels after EXIF orientation and after `rotate`; omitted = centred
 *   }
 *
 * Response 200: PhotoSheetResponse. The receipt is a normal UploadReceipt for the generated
 * PDF (pages = sheets), so /api/checkout accepts it with options
 * { product, perSheet, pageSize: 'A4', color: 'color', sided: 'single', copies: <sheets wanted> }.
 * The PDF is always one sheet: more sheets are ordered with `copies` (the quote charges the
 * shop's sheet price × copies).
 *
 * Errors: { success: false, error } with 400 (bad body, not an image, crop outside the image),
 * 401 (signed out), 403 (receipt of another user), 413 (image too large), 429 (rate limit),
 * 502 (storage unreachable).
 */
import type { PassportSize, PhotoProductId } from './layout';

export type CropRotation = 0 | 90 | 180 | 270;

export interface CropBox {
  x: number;
  y: number;
  width: number;
  height: number;
  rotate: CropRotation;
}

export interface PhotoSheetRequest {
  product: PhotoProductId;
  perSheet: number;
  size?: PassportSize;
  images: Array<{ receipt: string; crop?: CropBox }>;
}

export type PhotoSheetWarning = 'low_resolution';

/** Options for the generated PDF as an order file (what checkout and the quote expect). */
export interface PhotoSheetFileOptions {
  product: PhotoProductId;
  perSheet: number;
  pageSize: 'A4';
  color: 'color';
  sided: 'single';
}

export interface PhotoSheetResponse {
  success: true;
  receipt: string;
  /** Pages of the PDF (= sheets). */
  pages: number;
  sheets: number;
  perSheet: number;
  size?: PassportSize;
  fileName: string;
  /** JPEG data URL of the sheet, 800 px wide. */
  preview: string;
  /** Lowest resolution of any photo on the sheet, at most 300. */
  effectiveDpi: number;
  warnings: PhotoSheetWarning[];
  options: PhotoSheetFileOptions;
}

export const PHOTO_MAX_SOURCE_BYTES = 20 * 1024 * 1024;
export const PHOTO_MAX_SOURCE_PIXELS = 25_000_000;
/** Image types the photo sheet accepts (no SVG, GIF only as a still). */
export const PHOTO_IMAGE_MIMES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/tiff', 'image/heic', 'image/heif', 'image/gif'] as const;

export const PHOTO_WARNING_TEXT: Record<PhotoSheetWarning, string> = {
  low_resolution: 'This photo is low resolution and may print blurry',
};
