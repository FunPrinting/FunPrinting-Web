import { describe, expect, it } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import { drawWatermark, watermarkLayout, WATERMARK_TEXT } from '@/lib/previews/watermark';

describe('watermarkLayout', () => {
  it('runs along the page diagonal and covers the whole page', () => {
    const w = 600;
    const h = 849;
    const l = watermarkLayout(w, h);
    expect(l.angle).toBeCloseTo(-Math.atan2(h, w));
    expect(l.fontSize).toBe(43);
    // Lines spread evenly around the centre, far enough out to reach the corners
    const diag = Math.hypot(w, h);
    expect(l.offsets.length).toBeGreaterThanOrEqual(2);
    expect(Math.min(...l.offsets) + Math.max(...l.offsets)).toBeLessThanOrEqual(1);
    expect(Math.max(...l.offsets) + l.lineGap / 2).toBeGreaterThanOrEqual(diag / 2 - l.lineGap);
    expect(l.halfLength).toBeCloseTo(diag / 2);
    expect(l.alpha).toBeGreaterThan(0);
    expect(l.alpha).toBeLessThan(0.5);
  });
  it('keeps a readable size on tiny images and refuses empty ones', () => {
    expect(watermarkLayout(50, 80).fontSize).toBe(14);
    expect(() => watermarkLayout(0, 100)).toThrow(RangeError);
  });
});

describe('drawWatermark', () => {
  it('burns semi-transparent red text into a white page, in every quadrant', () => {
    const w = 300;
    const h = 420;
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    drawWatermark(ctx as never, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    const tinted = (x0: number, y0: number) => {
      let n = 0;
      for (let y = y0; y < y0 + h / 2; y++) for (let x = x0; x < x0 + w / 2; x++) {
        const i = (Math.floor(y) * w + Math.floor(x)) * 4;
        // Reddish, not opaque red: green/blue lowered, red stays high
        if (data[i] > 200 && data[i + 1] < 245 && data[i + 1] > 120) n++;
      }
      return n;
    };
    for (const [x, y] of [[0, 0], [w / 2, 0], [0, h / 2], [w / 2, h / 2]]) expect(tinted(x, y)).toBeGreaterThan(50);
    expect(WATERMARK_TEXT).toBe('FunPrinting preview');
  });
});
