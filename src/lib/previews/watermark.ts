/**
 * The "FunPrinting preview" watermark burned into template preview images
 * (docs/DOCUMENTS.md, "Template previews"). Pure layout maths plus one draw function that
 * works with any CanvasRenderingContext2D-like context (@napi-rs/canvas on the server).
 */
export const WATERMARK_TEXT = 'FunPrinting preview';

export interface WatermarkLayout {
  /** Rotation in radians: the page diagonal, bottom-left to top-right. */
  angle: number;
  fontSize: number;
  /** Distance between repeated lines, perpendicular to the text. */
  lineGap: number;
  /** Line offsets from the page centre (perpendicular to the text), covering the whole page. */
  offsets: number[];
  /** Half the length each line needs to cross the page. */
  halfLength: number;
  alpha: number;
}

/** Layout for a width × height image: a few diagonal lines that cover the whole page. */
export function watermarkLayout(width: number, height: number): WatermarkLayout {
  if (!(width > 0 && height > 0)) throw new RangeError('Watermark needs a positive width and height');
  const diagonal = Math.hypot(width, height);
  const angle = -Math.atan2(height, width);
  const fontSize = Math.max(14, Math.round(width / 14));
  const lineGap = fontSize * 5;
  // Lines perpendicular offsets from −diagonal/2 to +diagonal/2 so rotated text covers corners
  const count = Math.max(1, Math.ceil(diagonal / lineGap));
  const start = -((count - 1) * lineGap) / 2;
  const offsets = Array.from({ length: count }, (_, i) => Math.round(start + i * lineGap));
  return { angle, fontSize, lineGap, offsets, halfLength: diagonal / 2, alpha: 0.18 };
}

type Ctx = {
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(a: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  font: string;
  fillStyle: unknown;
  globalAlpha: number;
  textAlign: string;
  textBaseline: string;
};

/** Draws the watermark over what is already on the canvas. */
export function drawWatermark(ctx: Ctx, width: number, height: number, text = WATERMARK_TEXT): WatermarkLayout {
  const layout = watermarkLayout(width, height);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate(layout.angle);
  ctx.globalAlpha = layout.alpha;
  ctx.fillStyle = '#d00000';
  ctx.font = `bold ${layout.fontSize}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const step = Math.max(ctx.measureText(text).width + layout.fontSize * 2, 1);
  for (const y of layout.offsets) {
    // Repeat along the line so long diagonals are covered end to end
    for (let x = -layout.halfLength; x <= layout.halfLength; x += step) ctx.fillText(text, x + ((y / layout.lineGap) % 2 ? step / 2 : 0), y);
  }
  ctx.restore();
  return layout;
}
