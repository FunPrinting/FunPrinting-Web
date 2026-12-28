import { describe, expect, it } from 'vitest';
import { A4, GAP_MM, layoutPhotoSheet, MARGIN_MM, miniPrintCell, PhotoLayoutError, sheetCapacity, sheetsNeeded, type SheetLayout } from '@/lib/photo/layout';

const EPS = 1e-6;

function assertInsidePage(layout: SheetLayout) {
  for (const sheet of layout.sheets) {
    for (const p of sheet.placements) {
      expect(p.x).toBeGreaterThanOrEqual(layout.margin - EPS);
      expect(p.y).toBeGreaterThanOrEqual(layout.margin - EPS);
      expect(p.x + p.w).toBeLessThanOrEqual(A4.width - layout.margin + EPS);
      expect(p.y + p.h).toBeLessThanOrEqual(A4.height - layout.margin + EPS);
    }
    for (const m of sheet.cutMarks) {
      for (const [x, y] of [[m.x1, m.y1], [m.x2, m.y2]]) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(A4.width);
        expect(y).toBeLessThanOrEqual(A4.height);
      }
    }
  }
}

/** No two placements overlap and each pair is at least `gap` apart on one axis. */
function assertGaps(layout: SheetLayout) {
  for (const sheet of layout.sheets) {
    const ps = sheet.placements;
    for (let i = 0; i < ps.length; i++) {
      for (let j = i + 1; j < ps.length; j++) {
        const a = ps[i];
        const b = ps[j];
        const dx = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
        const dy = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
        expect(Math.max(dx, dy)).toBeGreaterThanOrEqual(layout.gap - EPS);
      }
    }
  }
}

describe('passport photos on A4', () => {
  it('uses ≥ 5 mm margins and ≥ 2 mm gaps', () => {
    expect(MARGIN_MM).toBeGreaterThanOrEqual(5);
    expect(GAP_MM).toBeGreaterThanOrEqual(2);
  });

  it('fits 5 columns × 6 rows = 30 photos of 35 × 45 mm', () => {
    // usable 198 × 285 mm; 5 × 35 + 4 × 3 = 187 ≤ 198 (6 would be 228); 6 × 45 + 5 × 3 = 285 ≤ 285
    expect(sheetCapacity({ product: 'passport_photo' })).toBe(30);
    const full = layoutPhotoSheet({ product: 'passport_photo', perSheet: 30 });
    expect(full.sheets).toHaveLength(1);
    expect(full.sheets[0].placements).toHaveLength(30);
    assertInsidePage(full);
    assertGaps(full);
  });

  it('fits 3 × 5 = 15 US visa photos of 51 × 51 mm', () => {
    expect(sheetCapacity({ product: 'passport_photo', size: 'square_51' })).toBe(15);
    const l = layoutPhotoSheet({ product: 'passport_photo', perSheet: 15, size: 'square_51' });
    expect(l.cell).toEqual({ width: 51, height: 51 });
    assertInsidePage(l);
    assertGaps(l);
  });

  it('24 requested at 8 per sheet → 3 sheets; 24 at full capacity → 1; 31 → 2 sheets, never past the page', () => {
    expect(sheetsNeeded(24, 8)).toBe(3);
    const eight = layoutPhotoSheet({ product: 'passport_photo', perSheet: 8, count: 24 });
    expect(eight.sheets.map((s) => s.placements.length)).toEqual([8, 8, 8]);
    assertInsidePage(eight);

    expect(layoutPhotoSheet({ product: 'passport_photo', perSheet: 30, count: 24 }).sheets).toHaveLength(1);
    const over = layoutPhotoSheet({ product: 'passport_photo', perSheet: 30, count: 31 });
    expect(over.sheets.map((s) => s.placements.length)).toEqual([30, 1]);
    assertInsidePage(over);
    // Items are numbered across sheets
    expect(over.sheets[1].placements[0].item).toBe(30);
  });

  it('refuses more per sheet than fit (the old app overflowed A4 with 24+)', () => {
    expect(() => layoutPhotoSheet({ product: 'passport_photo', perSheet: 31 })).toThrow(PhotoLayoutError);
    expect(() => layoutPhotoSheet({ product: 'passport_photo', perSheet: 16, size: 'square_51' })).toThrow(/At most 15/);
  });

  it('centres a small grid on the page', () => {
    const l = layoutPhotoSheet({ product: 'passport_photo', perSheet: 8 });
    const ps = l.sheets[0].placements;
    // 8 photos → 5 columns × 2 rows
    const left = Math.min(...ps.map((p) => p.x));
    const right = Math.max(...ps.map((p) => p.x + p.w));
    const top = Math.min(...ps.map((p) => p.y));
    const bottom = Math.max(...ps.map((p) => p.y + p.h));
    expect(right - left).toBeCloseTo(5 * 35 + 4 * 3);
    expect(bottom - top).toBeCloseTo(2 * 45 + 3);
    expect(left).toBeCloseTo(A4.width - right);
    expect(top).toBeCloseTo(A4.height - bottom);
    expect(ps.every((p) => p.w === 35 && p.h === 45 && p.slot === 0)).toBe(true);
  });

  it('draws 8 cut marks per photo, half the gap long between photos', () => {
    const l = layoutPhotoSheet({ product: 'passport_photo', perSheet: 4 });
    const marks = l.sheets[0].cutMarks;
    expect(marks).toHaveLength(32);
    const lengths = marks.map((m) => Math.hypot(m.x2 - m.x1, m.y2 - m.y1));
    expect(Math.min(...lengths)).toBeCloseTo(GAP_MM / 2);
    expect(Math.max(...lengths)).toBeCloseTo(3);
    // No mark enters another photo
    for (const m of marks) {
      for (const p of l.sheets[0].placements) {
        const mx = (m.x1 + m.x2) / 2;
        const my = (m.y1 + m.y2) / 2;
        expect(mx > p.x + EPS && mx < p.x + p.w - EPS && my > p.y + EPS && my < p.y + p.h - EPS).toBe(false);
      }
    }
  });
});

describe('ID card copies', () => {
  it('puts the back directly below the front, 85.6 × 54 mm each', () => {
    const l = layoutPhotoSheet({ product: 'id_card_copy', perSheet: 1 });
    const [front, back] = l.sheets[0].placements;
    expect(l.sheets[0].placements).toHaveLength(2);
    expect(front).toMatchObject({ slot: 0, item: 0, w: 85.6, h: 54 });
    expect(back).toMatchObject({ slot: 1, item: 0, w: 85.6, h: 54 });
    expect(back.x).toBeCloseTo(front.x);
    expect(back.y).toBeCloseTo(front.y + 54 + GAP_MM);
    assertInsidePage(l);
  });

  it('fits 4 front/back pairs (2 columns × 2 pairs) and refuses 5', () => {
    expect(sheetCapacity({ product: 'id_card_copy' })).toBe(4);
    const l = layoutPhotoSheet({ product: 'id_card_copy', perSheet: 4 });
    const ps = l.sheets[0].placements;
    expect(ps).toHaveLength(8);
    for (let item = 0; item < 4; item++) {
      const front = ps.find((p) => p.item === item && p.slot === 0)!;
      const back = ps.find((p) => p.item === item && p.slot === 1)!;
      expect(back.x).toBeCloseTo(front.x);
      expect(back.y).toBeGreaterThan(front.y);
    }
    assertInsidePage(l);
    assertGaps(l);
    expect(() => layoutPhotoSheet({ product: 'id_card_copy', perSheet: 5 })).toThrow(PhotoLayoutError);
  });

  it('front only: one card per copy', () => {
    const l = layoutPhotoSheet({ product: 'id_card_copy', perSheet: 2, sides: 1 });
    expect(l.sheets[0].placements.map((p) => p.slot)).toEqual([0, 0]);
    expect(sheetCapacity({ product: 'id_card_copy', sides: 1 })).toBe(10);
  });
});

describe('mini prints', () => {
  it.each([
    [2, 1, 2],
    [4, 2, 2],
    [6, 2, 3],
  ])('%i per sheet fill the page in %i × %i equal cells', (n, cols, rows) => {
    const l = layoutPhotoSheet({ product: 'mini_prints', perSheet: n });
    const ps = l.sheets[0].placements;
    expect(ps).toHaveLength(n);
    expect(new Set(ps.map((p) => p.x.toFixed(3))).size).toBe(cols);
    expect(new Set(ps.map((p) => p.y.toFixed(3))).size).toBe(rows);
    expect(ps.map((p) => p.slot)).toEqual(Array.from({ length: n }, (_, i) => i));
    // The cells fill the printable area exactly
    expect(Math.min(...ps.map((p) => p.x))).toBeCloseTo(MARGIN_MM);
    expect(Math.max(...ps.map((p) => p.x + p.w))).toBeCloseTo(A4.width - MARGIN_MM);
    expect(Math.min(...ps.map((p) => p.y))).toBeCloseTo(MARGIN_MM);
    expect(Math.max(...ps.map((p) => p.y + p.h))).toBeCloseTo(A4.height - MARGIN_MM);
    expect(miniPrintCell(n)).toEqual(l.cell);
    assertInsidePage(l);
    assertGaps(l);
  });
});
