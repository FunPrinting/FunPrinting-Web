/**
 * Crop maths for a fixed-aspect cropper (PhotoCropper, the customer app). Pure, browser-safe.
 *
 * The view is described in SOURCE pixels of the image after EXIF orientation and the
 * customer's rotation, so it does not depend on the size of the frame on screen:
 * - cx, cy: the source pixel at the centre of the frame;
 * - zoom ≥ 1: 1 = the largest crop of this aspect that fits the image;
 * - rotate: clockwise quarter turns.
 * The crop sent to POST /api/photo-sheet is viewToCrop(view).
 */
import type { CropBox, CropRotation } from './contract';

export const MAX_ZOOM = 5;

export interface Size {
  width: number;
  height: number;
}

export interface CropView {
  cx: number;
  cy: number;
  zoom: number;
  rotate: CropRotation;
}

export function rotated(natural: Size, rotate: CropRotation): Size {
  return rotate === 90 || rotate === 270 ? { width: natural.height, height: natural.width } : natural;
}

/** Crop size in source pixels at this zoom (aspect = width / height). */
export function cropSize(natural: Size, aspect: number, view: Pick<CropView, 'zoom' | 'rotate'>): Size {
  const r = rotated(natural, view.rotate);
  const baseW = Math.min(r.width, r.height * aspect);
  return { width: baseW / view.zoom, height: baseW / aspect / view.zoom };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Keeps the zoom in range and the crop inside the image. */
export function clampView(view: CropView, natural: Size, aspect: number): CropView {
  const zoom = clamp(Number.isFinite(view.zoom) ? view.zoom : 1, 1, MAX_ZOOM);
  const r = rotated(natural, view.rotate);
  const c = cropSize(natural, aspect, { zoom, rotate: view.rotate });
  return {
    zoom,
    rotate: view.rotate,
    cx: clamp(view.cx, c.width / 2, r.width - c.width / 2),
    cy: clamp(view.cy, c.height / 2, r.height - c.height / 2),
  };
}

export function initialView(natural: Size, rotate: CropRotation = 0): CropView {
  const r = rotated(natural, rotate);
  return { cx: r.width / 2, cy: r.height / 2, zoom: 1, rotate };
}

/** Turns the image a quarter turn (clockwise when dir = 1), keeping the same point centred. */
export function rotateView(view: CropView, natural: Size, aspect: number, dir: 1 | -1): CropView {
  const r = rotated(natural, view.rotate);
  const next = (((view.rotate + dir * 90) % 360) + 360) % 360 as CropRotation;
  // Clockwise: (x, y) in a w × h image → (h - y, x); anticlockwise: (y, w - x)
  const [cx, cy] = dir === 1 ? [r.height - view.cy, view.cx] : [view.cy, r.width - view.cx];
  return clampView({ cx, cy, zoom: view.zoom, rotate: next }, natural, aspect);
}

/** Zooms keeping the centre of the frame on the same source pixel. */
export function zoomView(view: CropView, natural: Size, aspect: number, zoom: number): CropView {
  return clampView({ ...view, zoom }, natural, aspect);
}

/** Moves the image by a drag of (dx, dy) screen pixels in a frame `frameWidth` px wide. */
export function panView(view: CropView, natural: Size, aspect: number, dx: number, dy: number, frameWidth: number): CropView {
  const c = cropSize(natural, aspect, view);
  const perScreenPx = c.width / frameWidth;
  return clampView({ ...view, cx: view.cx - dx * perScreenPx, cy: view.cy - dy * perScreenPx }, natural, aspect);
}

/** Whole-pixel crop box inside the rotated image. */
export function viewToCrop(view: CropView, natural: Size, aspect: number): CropBox {
  const v = clampView(view, natural, aspect);
  const r = rotated(natural, v.rotate);
  const c = cropSize(natural, aspect, v);
  const width = clamp(Math.round(c.width), 1, r.width);
  const height = clamp(Math.round(c.height), 1, r.height);
  return {
    x: clamp(Math.round(v.cx - c.width / 2), 0, r.width - width),
    y: clamp(Math.round(v.cy - c.height / 2), 0, r.height - height),
    width,
    height,
    rotate: v.rotate,
  };
}

/** Resolution the crop would print at, for a photo `widthMm` wide. */
export function cropDpi(crop: Pick<CropBox, 'width'>, widthMm: number): number {
  return Math.floor(crop.width / (widthMm / 25.4));
}
