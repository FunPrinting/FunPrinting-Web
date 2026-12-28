import 'server-only';
import QRCode from 'qrcode';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

/**
 * The printable QR poster of a shop (GET /api/partner/shops/[id]/poster).
 *
 * The QR code is drawn as vector squares, one per dark module, so it stays sharp at
 * any print size. Error correction "M" (15%) survives a crease or a smudge.
 */

export type PosterSize = 'a4' | 'a5';
export const POSTER_PAGE: Record<PosterSize, [number, number]> = { a4: [595.28, 841.89], a5: [419.53, 595.28] };
export const POSTER_QR_OPTIONS = { errorCorrectionLevel: 'M' } as const;
/** Light modules around the code, as the QR standard asks. */
const QUIET_ZONE = 4;

const BRAND = rgb(0.31, 0.275, 0.898); // indigo-600, --primary
const INK = rgb(0.13, 0.13, 0.16);
const MUTED = rgb(0.42, 0.42, 0.47);
const WHITE = rgb(1, 1, 1);

export interface PosterInput {
  url: string;
  code: string;
  shopName: string;
  businessName?: string;
  services: string[];
  size?: PosterSize;
}

/** Leaves out characters the standard PDF fonts can't draw (e.g. Devanagari, ₹). */
function drawable(font: PDFFont, text: string): string {
  const ok = new Set(font.getCharacterSet());
  const out = [...text].filter((ch) => ok.has(ch.codePointAt(0)!)).join('').replace(/\s+/g, ' ').trim();
  return out;
}

function fit(font: PDFFont, text: string, maxWidth: number, size: number, min: number): number {
  let s = size;
  while (s > min && font.widthOfTextAtSize(text, s) > maxWidth) s -= 1;
  return s;
}

function centered(page: PDFPage, font: PDFFont, text: string, y: number, size: number, color = INK) {
  const w = font.widthOfTextAtSize(text, size);
  page.drawText(text, { x: (page.getWidth() - w) / 2, y, size, font, color });
}

function wrap(font: PDFFont, words: string[], size: number, maxWidth: number, sep = '  ·  '): string[] {
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line}${sep}${w}` : w;
    if (line && font.widthOfTextAtSize(next, size) > maxWidth) {
      lines.push(line);
      line = w;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

export async function buildShopPoster(input: PosterInput): Promise<Uint8Array> {
  const size = input.size ?? 'a4';
  const [W, H] = POSTER_PAGE[size];
  const k = W / POSTER_PAGE.a4[0]; // everything is laid out for A4 and scaled
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([W, H]);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const mono = await pdf.embedFont(StandardFonts.CourierBold);
  pdf.setTitle(`${drawable(regular, input.shopName) || 'Shop'} - FunPrinting QR poster`);
  pdf.setCreator('FunPrinting');
  pdf.setProducer('FunPrinting');
  pdf.setSubject(input.url);
  const margin = 40 * k;
  const inner = W - margin * 2;

  // Brand band
  const band = 72 * k;
  page.drawRectangle({ x: 0, y: H - band, width: W, height: band, color: BRAND });
  centered(page, bold, 'FunPrinting', H - band / 2 - 10 * k, 28 * k, WHITE);

  // Shop name and call to action
  let y = H - band - 58 * k;
  const name = drawable(bold, input.shopName) || 'Print shop';
  const nameSize = fit(bold, name, inner, 34 * k, 16 * k);
  centered(page, bold, name, y, nameSize);
  if (input.businessName && input.businessName !== input.shopName) {
    const by = drawable(regular, `by ${input.businessName}`);
    if (by.length > 3) {
      y -= 22 * k;
      centered(page, regular, by, y, fit(regular, by, inner, 14 * k, 9 * k), MUTED);
    }
  }
  y -= 44 * k;
  centered(page, bold, 'Scan to print here', y, 26 * k, BRAND);

  // QR code
  const qr = QRCode.create(input.url, POSTER_QR_OPTIONS);
  const n = qr.modules.size;
  const qrSide = Math.min(inner * 0.78, 400 * k);
  const m = qrSide / (n + QUIET_ZONE * 2);
  const qrTop = y - 22 * k;
  const left = (W - qrSide) / 2;
  page.drawRectangle({ x: left, y: qrTop - qrSide, width: qrSide, height: qrSide, color: WHITE, borderColor: rgb(0.85, 0.85, 0.88), borderWidth: 1 });
  const ox = left + QUIET_ZONE * m;
  const oy = qrTop - QUIET_ZONE * m;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.modules.get(r, c)) page.drawRectangle({ x: ox + c * m, y: oy - (r + 1) * m, width: m, height: m, color: rgb(0, 0, 0) });
    }
  }

  // Short code (typed in the app when the camera can't scan) and the link
  y = qrTop - qrSide - 34 * k;
  centered(page, mono, input.code.split('').join(' '), y, 30 * k);
  y -= 18 * k;
  const link = drawable(regular, input.url.replace(/^https?:\/\//, ''));
  centered(page, regular, link, y, fit(regular, link, inner, 11 * k, 7 * k), MUTED);

  // Services
  const services = input.services.map((s) => drawable(regular, s)).filter(Boolean);
  if (services.length) {
    y -= 34 * k;
    centered(page, bold, 'Available here', y, 14 * k);
    for (const line of wrap(regular, services, 12 * k, inner).slice(0, 4)) {
      y -= 18 * k;
      centered(page, regular, line, y, 12 * k);
    }
  }

  // Footer
  const foot = 'Upload your files  ·  Pay online  ·  Collect your prints here';
  centered(page, regular, foot, margin * 0.8, fit(regular, foot, inner, 11 * k, 7 * k), MUTED);
  return pdf.save();
}
