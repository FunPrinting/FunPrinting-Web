import { describe, expect, it } from 'vitest';
import { countColorPixels, isColorPage } from '@/lib/order/colorPages';

/** A w×h RGBA image filled with `bg`, with `n` pixels set to `fg`. */
function image(n: number, fg: [number, number, number], bg: [number, number, number] = [255, 255, 255], size = 56 * 80) {
  const data = new Uint8ClampedArray(size * 4);
  for (let i = 0; i < size; i++) {
    const [r, g, b] = i < n ? fg : bg;
    data.set([r, g, b, 255], i * 4);
  }
  return data;
}

describe('colour page classifier', () => {
  it('a white page with black text is B&W', () => {
    expect(isColorPage(image(900, [0, 0, 0]))).toBe(false);
  });
  it('grey shades (scans, photos in B&W) are not colour', () => {
    expect(isColorPage(image(4480, [128, 130, 126]))).toBe(false);
    expect(isColorPage(image(4480, [200, 190, 185]))).toBe(false);
  });
  it('a coloured chart covering a fifth of the page is colour', () => {
    expect(isColorPage(image(900, [220, 40, 40]))).toBe(true);
    expect(isColorPage(image(900, [30, 90, 200]))).toBe(true);
  });
  it('a small coloured logo (under 0.5% of the page) does not count', () => {
    // 4480 pixels: 0.5% is 22.4
    expect(isColorPage(image(20, [220, 40, 40]))).toBe(false);
    expect(isColorPage(image(30, [220, 40, 40]))).toBe(true);
  });
  it('ignores near-white tints and near-black pixels', () => {
    expect(countColorPixels(image(4480, [255, 250, 235])).color).toBe(0);
    expect(countColorPixels(image(4480, [30, 0, 10])).color).toBe(0);
  });
  it('skips transparent pixels and respects custom thresholds', () => {
    const data = image(4480, [220, 40, 40]);
    for (let i = 3; i < data.length; i += 4) data[i] = 0;
    expect(isColorPage(data)).toBe(false);
    expect(isColorPage(image(100, [150, 120, 110]), { chroma: 30 })).toBe(true);
    expect(isColorPage(image(100, [150, 120, 110]))).toBe(false);
  });
});
