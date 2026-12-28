/**
 * Photo sheet layouts: where each photo goes on the paper, in millimetres.
 *
 * Pure module (no IO, no React) so the server renderer (src/lib/photo/render.ts), the
 * cropper (fixed aspect per product) and the customer app all use the same numbers.
 *
 * Coordinates: origin at the top-left corner of the paper, x to the right, y down.
 *
 * Rules:
 * - every photo stays inside a printer-safe margin (MARGIN_MM, ≥ 5 mm) on all sides;
 * - photos are GAP_MM apart (≥ 2 mm) so they can be cut apart without touching a neighbour;
 * - the grid of photos is centred on the page and never goes past the margins;
 * - passport photos and ID cards keep their real size (35 × 45 mm, 51 × 51 mm, 85.6 × 54 mm);
 *   mini prints divide the page into equal cells;
 * - thin cut marks start at each photo corner and point outward along its edges: half the gap
 *   long between photos (so neighbouring marks meet in the middle of the gap), CUT_MARK_MM
 *   long on the outside of the grid.
 *
 * ID card copies: one "copy" is the front with the back directly below it (two grid rows), so
 * the customer can cut out both sides of the same card. Front-only copies use one row each.
 */

export type PhotoProductId = 'passport_photo' | 'id_card_copy' | 'mini_prints';
export type PassportSize = 'passport_35x45' | 'square_51';

export interface Paper {
  width: number;
  height: number;
}
export const A4: Paper = { width: 210, height: 297 };

export const MARGIN_MM = 6;
export const GAP_MM = 3;
export const CUT_MARK_MM = 3;
/** Print resolution the renderer aims for. */
export const TARGET_DPI = 300;

export const PHOTO_SIZES_MM: Record<PassportSize, { width: number; height: number; label: string }> = {
  passport_35x45: { width: 35, height: 45, label: 'Passport 35 × 45 mm' },
  square_51: { width: 51, height: 51, label: 'US visa 51 × 51 mm (2 × 2 in)' },
};
export const ID_CARD_MM = { width: 85.6, height: 54 } as const;

export const PHOTO_PRODUCT_IDS: readonly PhotoProductId[] = ['passport_photo', 'id_card_copy', 'mini_prints'];
export function isPhotoProductId(v: unknown): v is PhotoProductId {
  return typeof v === 'string' && (PHOTO_PRODUCT_IDS as readonly string[]).includes(v);
}
export function isPassportSize(v: unknown): v is PassportSize {
  return v === 'passport_35x45' || v === 'square_51';
}

export class PhotoLayoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PhotoLayoutError';
  }
}

export interface LayoutRequest {
  product: PhotoProductId;
  /** Photos (passport), card copies (ID card) or prints (mini prints) on each sheet. */
  perSheet: number;
  /** How many in total; defaults to perSheet (one full sheet). */
  count?: number;
  /** Passport photos only. Default passport_35x45. */
  size?: PassportSize;
  /** ID card only: 2 = front and back (default), 1 = front only. */
  sides?: 1 | 2;
  paper?: Paper;
  margin?: number;
  gap?: number;
}

/** One photo on a sheet. */
export interface Placement {
  x: number;
  y: number;
  w: number;
  h: number;
  /**
   * Which source image fills it: passport always 0; ID card 0 = front, 1 = back;
   * mini prints the print's index on the sheet (the renderer repeats images to fill).
   */
  slot: number;
  /** Index of the photo / card copy / print in the whole order (0-based). */
  item: number;
}

export interface CutMark {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Sheet {
  placements: Placement[];
  cutMarks: CutMark[];
}

export interface SheetLayout {
  product: PhotoProductId;
  paper: Paper;
  margin: number;
  gap: number;
  /** Size of one photo (one card side for ID cards), mm. */
  cell: { width: number; height: number };
  /** The most that fit on one sheet with these margins and gaps. */
  capacity: number;
  perSheet: number;
  count: number;
  sheets: Sheet[];
}

interface Grid {
  cols: number;
  rows: number;
  cell: { width: number; height: number };
}

/** How many cells of this size fit in one dimension. */
const fitCount = (space: number, size: number, gap: number) => Math.max(0, Math.floor((space + gap + 1e-9) / (size + gap)));
const span = (n: number, size: number, gap: number) => n * size + Math.max(0, n - 1) * gap;

function checkGeometry(paper: Paper, margin: number, gap: number) {
  if (!(paper.width > 0 && paper.height > 0)) throw new PhotoLayoutError('Invalid paper size');
  if (!(margin >= 5)) throw new PhotoLayoutError('The margin must be at least 5 mm');
  if (!(gap >= 2)) throw new PhotoLayoutError('The gap must be at least 2 mm');
  if (paper.width <= 2 * margin || paper.height <= 2 * margin) throw new PhotoLayoutError('The paper is too small for the margins');
}

/** The real-size photo of a fixed-size product. */
export function fixedCell(product: Exclude<PhotoProductId, 'mini_prints'>, size: PassportSize = 'passport_35x45') {
  return product === 'id_card_copy' ? { width: ID_CARD_MM.width, height: ID_CARD_MM.height } : { width: PHOTO_SIZES_MM[size].width, height: PHOTO_SIZES_MM[size].height };
}

/** Grid for mini prints: equal cells filling the printable area, as square-ish as possible. */
function miniGrid(n: number, usableW: number, usableH: number, gap: number): Grid {
  let best: Grid | null = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const cell = { width: (usableW - (cols - 1) * gap) / cols, height: (usableH - (rows - 1) * gap) / rows };
    if (cell.width <= 0 || cell.height <= 0) continue;
    const empty = cols * rows - n;
    const bestEmpty = best ? best.cols * best.rows - n : Infinity;
    // Fewest empty cells first, then the largest short side (no thin strips)
    if (!best || empty < bestEmpty || (empty === bestEmpty && Math.min(cell.width, cell.height) > Math.min(best.cell.width, best.cell.height))) {
      best = { cols, rows, cell };
    }
  }
  if (!best) throw new PhotoLayoutError('Too many prints for one sheet');
  return best;
}

/** Size of one mini print for this many per sheet (the cropper's aspect ratio). */
export function miniPrintCell(perSheet: number, paper: Paper = A4, margin = MARGIN_MM, gap = GAP_MM) {
  checkGeometry(paper, margin, gap);
  if (!Number.isInteger(perSheet) || perSheet < 1 || perSheet > 48) throw new PhotoLayoutError('Choose between 1 and 48 prints per sheet');
  return miniGrid(perSheet, paper.width - 2 * margin, paper.height - 2 * margin, gap).cell;
}

/** Size of one photo (one card side) for a product: what the crop's aspect ratio must be. */
export function photoCell(product: PhotoProductId, opts: { perSheet?: number; size?: PassportSize } = {}) {
  return product === 'mini_prints' ? miniPrintCell(opts.perSheet ?? 4) : fixedCell(product, opts.size);
}

/** The most photos (passport), card copies (ID card) or prints that fit on one sheet. */
export function sheetCapacity(req: Omit<LayoutRequest, 'perSheet' | 'count'> & { perSheet?: number }): number {
  const paper = req.paper ?? A4;
  const margin = req.margin ?? MARGIN_MM;
  const gap = req.gap ?? GAP_MM;
  checkGeometry(paper, margin, gap);
  if (req.product === 'mini_prints') return 48;
  const cell = fixedCell(req.product, req.size);
  const cols = fitCount(paper.width - 2 * margin, cell.width, gap);
  const rows = fitCount(paper.height - 2 * margin, cell.height, gap);
  if (req.product === 'id_card_copy' && (req.sides ?? 2) === 2) return cols * Math.floor(rows / 2);
  return cols * rows;
}

/** Sheets needed for `count` items at `perSheet` per sheet. */
export function sheetsNeeded(count: number, perSheet: number): number {
  if (!Number.isInteger(count) || count < 1) throw new PhotoLayoutError('Count must be a whole number of at least 1');
  if (!Number.isInteger(perSheet) || perSheet < 1) throw new PhotoLayoutError('Per sheet must be a whole number of at least 1');
  return Math.ceil(count / perSheet);
}

/** Cut marks for the cells of one sheet (grid positions → occupied map decides mark length). */
function cutMarksFor(cells: Array<{ col: number; row: number; x: number; y: number; w: number; h: number }>, gap: number): CutMark[] {
  const taken = new Set(cells.map((c) => `${c.col},${c.row}`));
  const has = (col: number, row: number) => taken.has(`${col},${row}`);
  const marks: CutMark[] = [];
  for (const c of cells) {
    const left = has(c.col - 1, c.row) ? gap / 2 : CUT_MARK_MM;
    const right = has(c.col + 1, c.row) ? gap / 2 : CUT_MARK_MM;
    const up = has(c.col, c.row - 1) ? gap / 2 : CUT_MARK_MM;
    const down = has(c.col, c.row + 1) ? gap / 2 : CUT_MARK_MM;
    const x2 = c.x + c.w;
    const y2 = c.y + c.h;
    // Horizontal marks continue the top and bottom edges; vertical marks continue the sides
    marks.push(
      { x1: c.x - left, y1: c.y, x2: c.x, y2: c.y },
      { x1: c.x - left, y1: y2, x2: c.x, y2 },
      { x1: x2, y1: c.y, x2: x2 + right, y2: c.y },
      { x1: x2, y1: y2, x2: x2 + right, y2 },
      { x1: c.x, y1: c.y - up, x2: c.x, y2: c.y },
      { x1: x2, y1: c.y - up, x2, y2: c.y },
      { x1: c.x, y1: y2, x2: c.x, y2: y2 + down },
      { x1: x2, y1: y2, x2, y2: y2 + down }
    );
  }
  return marks;
}

/**
 * Lays out `count` items over as many sheets as needed, `perSheet` per sheet.
 * Throws PhotoLayoutError if perSheet does not fit on the paper.
 */
export function layoutPhotoSheet(req: LayoutRequest): SheetLayout {
  const paper = req.paper ?? A4;
  const margin = req.margin ?? MARGIN_MM;
  const gap = req.gap ?? GAP_MM;
  checkGeometry(paper, margin, gap);
  const perSheet = req.perSheet;
  const count = req.count ?? perSheet;
  const sheetCount = sheetsNeeded(count, perSheet);
  const usableW = paper.width - 2 * margin;
  const usableH = paper.height - 2 * margin;
  const sides = req.product === 'id_card_copy' ? (req.sides ?? 2) : 1;
  if (sides !== 1 && sides !== 2) throw new PhotoLayoutError('An ID card has 1 or 2 sides');

  let grid: Grid;
  let capacity: number;
  if (req.product === 'mini_prints') {
    capacity = 48;
    if (perSheet > capacity) throw new PhotoLayoutError(`At most ${capacity} mini prints fit on one sheet`);
    grid = miniGrid(perSheet, usableW, usableH, gap);
  } else {
    const cell = fixedCell(req.product, req.size);
    const maxCols = fitCount(usableW, cell.width, gap);
    const maxRows = fitCount(usableH, cell.height, gap);
    const maxItemRows = Math.floor(maxRows / sides);
    capacity = maxCols * maxItemRows;
    if (perSheet > capacity) {
      const what = req.product === 'id_card_copy' ? 'card copies' : 'photos';
      throw new PhotoLayoutError(`At most ${capacity} ${what} of this size fit on one sheet`);
    }
    const cols = Math.min(perSheet, maxCols);
    grid = { cols, rows: Math.ceil(perSheet / cols) * sides, cell };
  }

  const { cols, rows, cell } = grid;
  // Centre the full grid (sized for perSheet) on the page; partial last sheets keep the same positions
  const x0 = (paper.width - span(cols, cell.width, gap)) / 2;
  const y0 = (paper.height - span(rows, cell.height, gap)) / 2;
  const at = (col: number, row: number) => ({ col, row, x: x0 + col * (cell.width + gap), y: y0 + row * (cell.height + gap), w: cell.width, h: cell.height });

  const sheets: Sheet[] = [];
  for (let s = 0; s < sheetCount; s++) {
    const onSheet = Math.min(perSheet, count - s * perSheet);
    const cells: Array<ReturnType<typeof at> & { slot: number; item: number }> = [];
    for (let i = 0; i < onSheet; i++) {
      const col = i % cols;
      const itemRow = Math.floor(i / cols);
      const item = s * perSheet + i;
      for (let side = 0; side < sides; side++) {
        const slot = req.product === 'mini_prints' ? i : side;
        cells.push({ ...at(col, itemRow * sides + side), slot, item });
      }
    }
    sheets.push({
      placements: cells.map(({ x, y, w, h, slot, item }) => ({ x, y, w, h, slot, item })),
      cutMarks: cutMarksFor(cells, gap),
    });
  }
  return { product: req.product, paper, margin, gap, cell: { ...cell }, capacity, perSheet, count, sheets };
}

/** Millimetres to PDF points (1 pt = 1/72 in). */
export const mmToPt = (mm: number) => (mm * 72) / 25.4;
/** Millimetres to pixels at a resolution. */
export const mmToPx = (mm: number, dpi = TARGET_DPI) => Math.round((mm * dpi) / 25.4);
