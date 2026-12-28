import sharp from 'sharp';
import { PDFDocument, PDFName, PDFDict, PDFRawStream, PDFRef, PDFArray, PDFNumber } from 'pdf-lib';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { assertCropInside, defaultCrop, inspectImage, PhotoRenderError, renderPhotoSheet } from '@/lib/photo/render';
import { layoutPhotoSheet, mmToPt } from '@/lib/photo/layout';

const solid = (w: number, h: number, color = '#3366ff') => sharp({ create: { width: w, height: h, channels: 3, background: color } }).jpeg().toBuffer();

/** Images drawn on page 1: their transform (cm operator) and pixel size. */
async function drawnImages(pdf: Buffer) {
  const doc = await PDFDocument.load(pdf);
  const page = doc.getPage(0);
  const contents = page.node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray() : [contents!];
  let ops = '';
  for (const ref of streams) {
    const s = doc.context.lookup(ref as PDFRef) as PDFRawStream;
    const raw = Buffer.from(s.getContents());
    const filter = s.dict.get(PDFName.of('Filter'));
    ops += (filter ? inflateSync(raw) : raw).toString('latin1') + '\n';
  }
  // Each drawImage is "q <cm>… /Name Do Q": compose the cm matrices to get the placement
  const draws = [...ops.matchAll(/q\s+([\s\S]*?)\/(\S+) Do\s+Q/g)].map((m) => {
    let t = [1, 0, 0, 1, 0, 0];
    for (const c of m[1].matchAll(/([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) cm/g)) {
      const [a, b, cc, d, e, f] = c.slice(1).map(Number);
      t = [a * t[0] + b * t[2], a * t[1] + b * t[3], cc * t[0] + d * t[2], cc * t[1] + d * t[3], e * t[0] + f * t[2] + t[4], e * t[1] + f * t[3] + t[5]];
    }
    return { w: t[0], h: t[3], x: t[4], y: t[5], name: m[2] };
  });
  const xobjects = (page.node.Resources()!.lookup(PDFName.of('XObject')) as PDFDict) ?? null;
  const pixels = (name: string) => {
    const img = doc.context.lookup(xobjects.get(PDFName.of(name)) as PDFRef) as PDFRawStream;
    return { width: (img.dict.get(PDFName.of('Width')) as PDFNumber).asNumber(), height: (img.dict.get(PDFName.of('Height')) as PDFNumber).asNumber() };
  };
  const refOf = (name: string) => String(xobjects.get(PDFName.of(name)));
  return { doc, page, draws, pixels, refOf };
}

const PT_PER_MM = 72 / 25.4;

describe('renderPhotoSheet', () => {
  it('makes an exact A4 page with passport photos at 35 × 45 mm (±0.5 mm) and 300 DPI', async () => {
    const result = await renderPhotoSheet({ product: 'passport_photo', perSheet: 8, images: [{ buffer: await solid(1200, 1600) }] });
    expect(result.sheets).toBe(1);
    expect(result.perSheet).toBe(8);
    const { doc, page, draws, pixels, refOf } = await drawnImages(result.pdf);
    expect(doc.getPageCount()).toBe(1);
    expect(page.getWidth()).toBe(595.28);
    expect(page.getHeight()).toBe(841.89);
    expect(draws).toHaveLength(8);
    const layout = layoutPhotoSheet({ product: 'passport_photo', perSheet: 8 });
    for (const [i, d] of draws.entries()) {
      expect(Math.abs(d.w / PT_PER_MM - 35)).toBeLessThan(0.5);
      expect(Math.abs(d.h / PT_PER_MM - 45)).toBeLessThan(0.5);
      const p = layout.sheets[0].placements[i];
      expect(Math.abs(d.x - mmToPt(p.x)) / PT_PER_MM).toBeLessThan(0.5);
      expect(Math.abs(841.89 - d.y - mmToPt(p.y + p.h)) / PT_PER_MM).toBeLessThan(0.5);
    }
    // One embedded image, reused, resized to 413 × 531 px (35 × 45 mm at 300 DPI)
    expect(new Set(draws.map((d) => refOf(d.name))).size).toBe(1);
    expect(pixels(draws[0].name)).toEqual({ width: 413, height: 531 });
    expect(result.effectiveDpi).toBe(300);
    expect(result.warnings).toEqual([]);
    // Preview: 800 px wide JPEG of the A4 sheet
    const meta = await sharp(result.preview).metadata();
    expect(meta).toMatchObject({ format: 'jpeg', width: 800, height: 1131 });
  });

  it('never upscales a tiny photo, and warns that it is low resolution', async () => {
    const result = await renderPhotoSheet({ product: 'passport_photo', perSheet: 4, images: [{ buffer: await solid(140, 180) }] });
    // 140 px over 35 mm = 101.6 DPI
    expect(result.effectiveDpi).toBe(101);
    expect(result.warnings).toEqual(['low_resolution']);
    const { draws, pixels } = await drawnImages(result.pdf);
    const px = pixels(draws[0].name);
    expect(px.width).toBeLessThanOrEqual(140);
    expect(px.height).toBeLessThanOrEqual(180);
    // Still printed at the real size
    expect(Math.abs(draws[0].w / PT_PER_MM - 35)).toBeLessThan(0.5);
  });

  it('respects EXIF orientation before the crop, and strips EXIF', async () => {
    // Stored 600 × 400 with the left half red; orientation 6 shows it as 400 × 600 with red on top
    const red = await sharp({ create: { width: 300, height: 400, channels: 3, background: '#ff0000' } }).png().toBuffer();
    const stored = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#0000ff' } })
      .composite([{ input: red, left: 0, top: 0 }])
      .jpeg({ quality: 95 })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect(await inspectImage(stored)).toMatchObject({ width: 400, height: 600 });

    // A 35:45 crop from the top of the displayed image must be red
    const top = await renderPhotoSheet({ product: 'passport_photo', perSheet: 4, images: [{ buffer: stored, crop: { x: 0, y: 0, width: 210, height: 270, rotate: 0 } }] });
    const bottom = await renderPhotoSheet({ product: 'passport_photo', perSheet: 4, images: [{ buffer: stored, crop: { x: 0, y: 330, width: 210, height: 270, rotate: 0 } }] });
    const centrePixel = async (pdf: Buffer) => {
      const { doc, draws } = await drawnImages(pdf);
      const page = doc.getPage(0);
      const xobjects = page.node.Resources()!.lookup(PDFName.of('XObject')) as PDFDict;
      const img = doc.context.lookup(xobjects.get(PDFName.of(draws[0].name)) as PDFRef) as PDFRawStream;
      const jpeg = Buffer.from(img.getContents());
      const meta = await sharp(jpeg).metadata();
      expect(meta.exif).toBeUndefined();
      expect(meta.orientation).toBeUndefined();
      const { data } = await sharp(jpeg).extract({ left: Math.floor(meta.width! / 2), top: Math.floor(meta.height! / 2), width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
      return [...data];
    };
    const [r1, , b1] = await centrePixel(top.pdf);
    const [r2, , b2] = await centrePixel(bottom.pdf);
    expect(r1).toBeGreaterThan(200);
    expect(b1).toBeLessThan(60);
    expect(b2).toBeGreaterThan(200);
    expect(r2).toBeLessThan(60);
  });

  it('ID card: front and back are two different images, back below front', async () => {
    const result = await renderPhotoSheet({
      product: 'id_card_copy',
      perSheet: 2,
      images: [{ buffer: await solid(1100, 700, '#ff0000') }, { buffer: await solid(1100, 700, '#00ff00') }],
    });
    const { draws, refOf } = await drawnImages(result.pdf);
    expect(draws).toHaveLength(4);
    expect(new Set(draws.map((d) => refOf(d.name))).size).toBe(2);
    // Front (top) at a higher PDF y than back
    expect(draws[0].y).toBeGreaterThan(draws[1].y);
    expect(draws[0].x).toBeCloseTo(draws[1].x);
    for (const d of draws) {
      expect(Math.abs(d.w / PT_PER_MM - 85.6)).toBeLessThan(0.5);
      expect(Math.abs(d.h / PT_PER_MM - 54)).toBeLessThan(0.5);
    }
  });

  it('mini prints repeat the images to fill the sheet', async () => {
    const result = await renderPhotoSheet({ product: 'mini_prints', perSheet: 6, images: [{ buffer: await solid(1500, 1500, '#ff0000') }, { buffer: await solid(1500, 1500, '#00ff00') }] });
    const { draws, refOf } = await drawnImages(result.pdf);
    expect(draws).toHaveLength(6);
    const refs = draws.map((d) => refOf(d.name));
    expect(new Set(refs).size).toBe(2);
    expect(refs[0]).toBe(refs[2]);
    expect(refs[1]).toBe(refs[3]);
  });

  it('refuses crops outside the image or of the wrong shape, and non-images', async () => {
    const buffer = await solid(400, 600);
    await expect(renderPhotoSheet({ product: 'passport_photo', perSheet: 4, images: [{ buffer, crop: { x: 300, y: 0, width: 350, height: 450, rotate: 0 } }] })).rejects.toThrow(PhotoRenderError);
    // After a 90° turn the image is 600 × 400: a 350 × 450 crop no longer fits
    expect(() => assertCropInside({ x: 0, y: 0, width: 350, height: 450, rotate: 90 }, { width: 400, height: 600 })).toThrow(/inside the 600 × 400/);
    expect(() => assertCropInside({ x: 0, y: 0, width: 300, height: 300, rotate: 0 }, { width: 400, height: 600 }, 35 / 45)).toThrow(/shape/);
    await expect(inspectImage(Buffer.from('%PDF-1.7 not an image'))).rejects.toMatchObject({ code: 'not_image' });
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    await expect(inspectImage(svg)).rejects.toMatchObject({ code: 'not_image' });
  });

  it('default crop is the largest centred box with the photo shape', () => {
    expect(defaultCrop({ width: 1000, height: 1000 }, 35 / 45)).toEqual({ x: 111, y: 0, width: 778, height: 1000, rotate: 0 });
  });
});
