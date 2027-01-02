import PizZip from 'pizzip';
import { assertPartSizes, DocxFileError, getTargetXmlPaths, openDocx, PLACEHOLDER_PATTERN } from '@/lib/docxProcessor';
import { MAX_PHOTO_BYTES, type TemplateField } from '@/lib/templateFields';

/**
 * Photo fields, for both engines. The creator puts a placeholder picture in the document and
 * sets its alt text (description or title) to `{{Photo}}`. Filling points that picture at the
 * customer's JPEG/PNG and crops it (centre) to the placeholder's shape, so the layout is kept.
 * No image is re-encoded: the crop is DrawingML's `a:srcRect`.
 */

const DRAWING = /<w:drawing>[\s\S]*?<\/w:drawing>/g;
const NAME = new RegExp(PLACEHOLDER_PATTERN.source, 'u');

const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** The `{{name}}` in a drawing's alt text, or null. */
function photoName(drawingXml: string): string | null {
  const docPr = /<wp:docPr\b[^>]*>/.exec(drawingXml)?.[0];
  if (!docPr) return null;
  for (const attr of ['descr', 'title']) {
    const value = new RegExp(`\\s${attr}="([^"]*)"`).exec(docPr)?.[1];
    const m = value ? NAME.exec(unescape(value)) : null;
    if (m) return m[1].replace(/\s+/g, ' ').trim();
  }
  return null;
}

/** Photo fields of a document: pictures whose alt text is `{{Name}}`. */
export function extractPhotoFields(buffer: Buffer): TemplateField[] {
  const zip = openDocx(buffer);
  const parts = getTargetXmlPaths(zip);
  assertPartSizes(zip, parts);
  const found = new Map<string, TemplateField>();
  for (const part of parts) {
    const xml = zip.file(part)?.asText() ?? '';
    if (!xml.includes('<w:drawing>')) continue;
    for (const d of xml.match(DRAWING) ?? []) {
      const name = photoName(d);
      if (name && !found.has(name.toLowerCase())) found.set(name.toLowerCase(), { name, label: name, type: 'photo', required: true });
    }
  }
  return [...found.values()];
}

export type PhotoKind = 'png' | 'jpeg';

/** PNG or JPEG by the file's first bytes (never by name or the browser's type). */
export function photoKind(buf: Buffer): PhotoKind | null {
  if (buf.length > 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  return null;
}

/** Width and height in pixels, from the PNG header or the JPEG frame marker. */
export function photoSize(buf: Buffer): { width: number; height: number } | null {
  const kind = photoKind(buf);
  if (kind === 'png') return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (kind === 'jpeg') {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1];
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        i += 2;
        continue;
      }
      const len = buf.readUInt16BE(i + 2);
      // Start of frame (baseline, progressive, …), not DHT/JPG/DAC
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
}

/** A customer's photo, checked: JPEG or PNG by content, at most MAX_PHOTO_BYTES, with readable dimensions. */
export function checkPhoto(buf: Buffer): { kind: PhotoKind; width: number; height: number } {
  if (buf.length > MAX_PHOTO_BYTES) throw new DocxFileError('The photo is too large. The limit is 5 MB.');
  const kind = photoKind(buf);
  const size = kind ? photoSize(buf) : null;
  if (!kind || !size || !size.width || !size.height) throw new DocxFileError('Upload the photo as a JPEG or PNG image.');
  return { kind, ...size };
}

/** `a:srcRect` that crops the centre of an image of `img` shape to the `box` shape (1/1000 %). */
function centreCrop(img: { width: number; height: number }, box: { cx: number; cy: number }): string {
  if (!box.cx || !box.cy) return '';
  const imgAspect = img.width / img.height;
  const boxAspect = box.cx / box.cy;
  if (Math.abs(imgAspect - boxAspect) < 0.001) return '';
  if (imgAspect > boxAspect) {
    const cut = Math.round(((1 - boxAspect / imgAspect) / 2) * 100000);
    return `<a:srcRect l="${cut}" r="${cut}"/>`;
  }
  const cut = Math.round(((1 - imgAspect / boxAspect) / 2) * 100000);
  return `<a:srcRect t="${cut}" b="${cut}"/>`;
}

const IMAGE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';

function relsPathOf(part: string): string {
  const slash = part.lastIndexOf('/');
  return `${part.slice(0, slash)}/_rels/${part.slice(slash + 1)}.rels`;
}

/**
 * Puts each photo into the pictures whose alt text names it. `photos` maps field names
 * (any case) to checked JPEG/PNG bytes; pictures without a photo are left as they are.
 */
export function fillPhotos(docx: Buffer, photos: Record<string, Buffer>): Buffer {
  const byName = new Map(Object.entries(photos).map(([k, v]) => [k.replace(/\s+/g, ' ').trim().toLowerCase(), v]));
  if (!byName.size) return docx;
  const zip = new PizZip(docx);
  const parts = getTargetXmlPaths(zip);
  let counter = 0;
  const added = new Map<Buffer, string>(); // one media part per photo
  const kinds = new Set<PhotoKind>();
  for (const part of parts) {
    const xml = zip.file(part)?.asText() ?? '';
    if (!xml.includes('<w:drawing>')) continue;
    const relsPath = relsPathOf(part);
    let rels = zip.file(relsPath)?.asText() ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    const relIds = new Map<string, string>();
    const next = xml.replace(DRAWING, (d) => {
      const name = photoName(d);
      const photo = name ? byName.get(name.toLowerCase()) : undefined;
      if (!name || !photo || !/<a:blip\b[^>]*r:embed="/.test(d)) return d;
      const info = checkPhoto(photo);
      kinds.add(info.kind);
      let media = added.get(photo);
      if (!media) {
        media = `media/fp_photo_${++counter}.${info.kind === 'png' ? 'png' : 'jpeg'}`;
        zip.file(`word/${media}`, photo, { binary: true });
        added.set(photo, media);
      }
      let rId = relIds.get(media);
      if (!rId) {
        rId = `rIdFpPhoto${relIds.size + 1}`;
        while (rels.includes(`Id="${rId}"`)) rId += 'x';
        rels = rels.replace('</Relationships>', `<Relationship Id="${rId}" Type="${IMAGE_REL}" Target="${part.startsWith('word/') ? media : `/word/${media}`}"/></Relationships>`);
        relIds.set(media, rId);
      }
      const ext = /<wp:extent\s+cx="(\d+)"\s+cy="(\d+)"/.exec(d);
      const crop = ext ? centreCrop(info, { cx: Number(ext[1]), cy: Number(ext[2]) }) : '';
      return d
        .replace(/(<a:blip\b[^>]*r:embed=")[^"]*(")/, `$1${rId}$2`)
        .replace(/<a:srcRect\b[^>]*\/>|<a:srcRect\b[^>]*>[\s\S]*?<\/a:srcRect>/, '')
        .replace(/(<a:blip\b[^>]*\/>|<a:blip\b[^>]*>[\s\S]*?<\/a:blip>)/, `$1${crop}`)
        .replace(/(<wp:docPr\b[^>]*?\s)(descr|title)="[^"]*"/g, (_, a, attr) => `${a}${attr}="${name.replace(/[&<>"]/g, '')}"`);
    });
    if (next !== xml) {
      zip.file(part, next);
      zip.file(relsPath, rels);
    }
  }
  if (!added.size) return docx;
  const typesPath = '[Content_Types].xml';
  let types = zip.file(typesPath)?.asText() ?? '';
  for (const kind of kinds) {
    const ext = kind === 'png' ? 'png' : 'jpeg';
    if (!new RegExp(`Extension="${ext}"`, 'i').test(types)) types = types.replace('</Types>', `<Default Extension="${ext}" ContentType="image/${kind}"/></Types>`);
  }
  zip.file(typesPath, types);
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}
