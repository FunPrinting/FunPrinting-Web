import { describe, expect, it } from 'vitest';
import { clampView, initialView, MAX_ZOOM, panView, rotateView, viewToCrop, zoomView } from '@/lib/photo/cropMath';
import { assertCropInside } from '@/lib/photo/render';

const natural = { width: 4000, height: 3000 };
const aspect = 35 / 45;

describe('crop maths', () => {
  it('starts with the largest centred crop of the photo shape', () => {
    const crop = viewToCrop(initialView(natural), natural, aspect);
    expect(crop).toEqual({ x: 833, y: 0, width: 2333, height: 3000, rotate: 0 });
    expect(() => assertCropInside(crop, natural, aspect)).not.toThrow();
  });

  it('zoom and pan stay inside the image', () => {
    let v = zoomView(initialView(natural), natural, aspect, 2);
    v = panView(v, natural, aspect, 10_000, 10_000, 300);
    const crop = viewToCrop(v, natural, aspect);
    expect(crop.x).toBe(0);
    expect(crop.y).toBe(0);
    expect(crop.height).toBe(1500);
    expect(clampView({ ...v, zoom: 99 }, natural, aspect).zoom).toBe(MAX_ZOOM);
    expect(() => assertCropInside(crop, natural, aspect)).not.toThrow();
  });

  it('rotation swaps the image size and keeps the crop valid for the server', () => {
    let v = initialView(natural);
    for (const expected of [90, 180, 270, 0]) {
      v = rotateView(v, natural, aspect, 1);
      expect(v.rotate).toBe(expected);
      const crop = viewToCrop(v, natural, aspect);
      expect(() => assertCropInside(crop, natural, aspect)).not.toThrow();
    }
    const quarter = viewToCrop(rotateView(initialView(natural), natural, aspect, -1), natural, aspect);
    expect(quarter.rotate).toBe(270);
    // Rotated image is 3000 × 4000: the full width fits
    expect(quarter.width).toBe(3000);
  });
});
