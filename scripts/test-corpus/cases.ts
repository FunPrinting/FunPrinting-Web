/**
 * A corpus of realistic .docx templates for the template pipeline (src/lib/docxProcessor.ts).
 * Each case builds its file in memory, so the vitest suite (src/lib/__tests__/docxCorpus.test.ts)
 * needs no files. scripts/test-corpus/make-docx-corpus.ts writes them to disk and adds files
 * that need LibreOffice or textutil to produce.
 */
import { deflateSync } from 'node:zlib';
import PizZip from 'pizzip';
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  FootnoteReferenceRun,
  Header,
  ImageRun,
  LevelFormat,
  PageBreak,
  PageNumber,
  PageOrientation,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  Textbox,
  CommentRangeStart,
  CommentRangeEnd,
  CommentReference,
  WidthType,
  VerticalMergeType,
} from 'docx';

export interface CorpusCase {
  id: string;
  title: string;
  build: () => Promise<Buffer>;
  /** Form values the customer types in. */
  data: Record<string, string>;
  /** What extractPlaceholders must return (compared as a set; duplicates are an error). */
  placeholders?: string[];
  /** Text that must appear in the filled document (any story: body, headers, notes, text boxes). */
  expect?: string[];
  /** Text that must not appear in the filled document. */
  forbid?: string[];
  /** Text from the template that must survive filling unchanged. */
  keep?: string[];
  /** Expected text mammoth does not show (it reads only the VML fallback of a text box and skips w:fldSimple). */
  mammothSkips?: string[];
  /** Expected text a PDF renderer does not draw (the unused copy of a text box). */
  pdfSkips?: string[];
  /** Filling (and extracting) must be refused with this message. */
  error?: RegExp;
  /** For the LibreOffice check (scripts/test-corpus/convert-check.mjs). */
  pdf?: { minPages?: number; landscapePage?: boolean; text?: string[] };
}

const W_NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

/** A docx made with the `docx` library (Word-like XML), with the paragraph `@@RAW@@` replaced by raw body XML. */
async function withRawBody(rawXml: string, extra: { before?: Paragraph[]; after?: Paragraph[] } = {}): Promise<Buffer> {
  const doc = new Document({ sections: [{ children: [...(extra.before ?? []), new Paragraph('@@RAW@@'), ...(extra.after ?? [])] }] });
  const zip = new PizZip(await Packer.toBuffer(doc));
  const xml = zip.file('word/document.xml')!.asText();
  const replaced = xml.replace(/<w:p(?:\s[^>]*)?>(?:(?!<w:p[\s>])[\s\S])*?@@RAW@@[\s\S]*?<\/w:p>/, () => rawXml);
  if (replaced === xml) throw new Error('raw marker not found');
  zip.file('word/document.xml', replaced);
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

const pack = (doc: Document) => Packer.toBuffer(doc);

/** Add a part with its relationship from document.xml and its content type. */
function addPart(buf: Buffer, part: string, xml: string, relType: string, contentType: string): Buffer {
  const zip = new PizZip(buf);
  zip.file(`word/${part}`, xml);
  const relsPath = 'word/_rels/document.xml.rels';
  const rels = zip.file(relsPath)!.asText();
  zip.file(relsPath, rels.replace('</Relationships>', `<Relationship Id="rIdX${part.replace(/\W/g, '')}" Type="${relType}" Target="${part}"/></Relationships>`));
  const ct = zip.file('[Content_Types].xml')!.asText();
  zip.file('[Content_Types].xml', ct.replace('</Types>', `<Override PartName="/word/${part}" ContentType="${contentType}"/></Types>`));
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** A PNG of the given size: a gradient, or random noise (does not compress, for a large file). */
export function makePng(width: number, height: number, noise = false): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let seed = 12345;
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      const i = row + 1 + x * 3;
      if (noise) {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
        raw[i] = seed >>> 24;
        raw[i + 1] = (seed >>> 16) & 0xff;
        raw[i + 2] = (seed >>> 8) & 0xff;
      } else {
        raw[i] = (x * 255) / width;
        raw[i + 1] = (y * 255) / height;
        raw[i + 2] = 128;
      }
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: noise ? 0 : 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const p = (text: string) => new Paragraph({ children: [new TextRun(text)] });
const r = (text: string, rPr = '') => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;

const manyFields = Array.from({ length: 60 }, (_, i) => `Field${String(i + 1).padStart(2, '0')}`);
const longValue = 'Department of Computer Science and Engineering, '.repeat(40).trim();
const HINDI_NAME = 'पूरा नाम';
const HINDI_VALUE = 'आदित्य पाण्डेय';

export const corpusCases: CorpusCase[] = [
  {
    id: 'c01-plain',
    title: 'Plain paragraphs, one placeholder each',
    build: () =>
      pack(
        new Document({
          sections: [{ children: [p('Name: {{Name}}'), p('Roll number: {{Roll Number}}'), p('Department: {{department}}'), p('Signature ____________')] }],
        })
      ),
    data: { Name: 'Aditya Pandey', 'Roll Number': '22CS101', department: 'CSE' },
    placeholders: ['Name', 'Roll Number', 'department'],
    expect: ['Name: Aditya Pandey', 'Roll number: 22CS101', 'Department: CSE'],
    keep: ['Signature ____________'],
  },
  {
    id: 'c02-split-runs',
    title: 'Placeholders split across runs (bold/italic), proofErr, bookmarks, w:lang, rsid, tracked insertion',
    build: () =>
      withRawBody(
        [
          // {{ bold, Full italic, " Name}}" normal
          `<w:p w:rsidR="00A1" w:rsidRDefault="00A1"><w:r w:rsidRPr="00B2"><w:t xml:space="preserve">Student: </w:t></w:r>${r('{{', '<w:b/>')}${r('Full', '<w:i/>')}${r(' Name}}')}</w:p>`,
          // proofErr + bookmark + lang between pieces
          `<w:p><w:r><w:t>Roll: {</w:t></w:r><w:proofErr w:type="spellStart"/><w:bookmarkStart w:id="0" w:name="_GoBack"/><w:r><w:rPr><w:lang w:val="en-IN"/></w:rPr><w:t>{Roll</w:t></w:r><w:bookmarkEnd w:id="0"/><w:proofErr w:type="spellEnd"/><w:r><w:rPr><w:lang w:val="en-US"/></w:rPr><w:t>No}</w:t></w:r><w:r><w:t>}</w:t></w:r></w:p>`,
          // one character per run
          `<w:p>${'{{Course}}'.split('').map((c) => r(c, '<w:color w:val="FF0000"/>')).join('')}</w:p>`,
          // tracked insertion holding the end of the placeholder
          `<w:p><w:r><w:t>Batch: {{Ba</w:t></w:r><w:ins w:id="5" w:author="Teacher" w:date="2024-01-01T00:00:00Z"><w:r><w:t>tch}}</w:t></w:r></w:ins></w:p>`,
          // smart tag / no-break hyphen / tab inside the paragraph
          `<w:p><w:r><w:t>Year</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>{{</w:t></w:r><w:r><w:rPr><w:noProof/></w:rPr><w:t>Year}}</w:t></w:r></w:p>`,
        ].join('')
      ),
    data: { 'Full Name': 'Riya Sharma', RollNo: 'R-17', Course: 'B.Tech', Batch: '2022-26', Year: 'Third' },
    placeholders: ['Full Name', 'RollNo', 'Course', 'Batch', 'Year'],
    expect: ['Student: Riya Sharma', 'Roll: R-17', 'B.Tech', 'Batch: 2022-26', 'Third'],
    forbid: ['{{', '}}'],
  },
  {
    id: 'c03-repeat-many',
    title: 'Same placeholder 40 times, 60 distinct placeholders',
    build: () =>
      pack(
        new Document({
          sections: [
            {
              children: [
                ...Array.from({ length: 20 }, (_, i) => p(`Line ${i + 1}: {{Name}} and again {{Name}}`)),
                ...manyFields.map((f) => p(`${f} = {{${f}}}`)),
              ],
            },
          ],
        })
      ),
    data: { Name: 'Kartik', ...Object.fromEntries(manyFields.map((f, i) => [f, `value-${i + 1}`])) },
    placeholders: ['Name', ...manyFields],
    expect: ['Line 20: Kartik and again Kartik', 'Field01 = value-1', 'Field60 = value-60'],
    forbid: ['{{'],
  },
  {
    id: 'c04-tables',
    title: 'Tables, nested table, merged cells (column span and vertical merge)',
    build: () => {
      const cell = (t: string, o: Record<string, unknown> = {}) => new TableCell({ children: [p(t)], ...o });
      // Real widths: the docx library's default grid is 100 twips per column, which LibreOffice draws too narrow to show text
      const inner = new Table({ width: { size: 3000, type: WidthType.DXA }, columnWidths: [2000, 1000], rows: [new TableRow({ children: [cell('Inner: {{Inner Value}}'), cell('x')] })] });
      return pack(
        new Document({
          sections: [
            {
              children: [
                new Table({
                  width: { size: 100, type: WidthType.PERCENTAGE },
                  rows: [
                    new TableRow({ children: [cell('Name'), cell('{{Name}}')] }),
                    new TableRow({ children: [cell('Spans two columns: {{Address}}', { columnSpan: 2 })] }),
                    new TableRow({ children: [cell('Merged {{Subject}}', { verticalMerge: VerticalMergeType.RESTART }), cell('Marks {{Marks}}')] }),
                    new TableRow({ children: [cell('', { verticalMerge: VerticalMergeType.CONTINUE }), cell('Grade {{Grade}}')] }),
                    new TableRow({ children: [new TableCell({ children: [p('Nested:'), inner] }), cell('{{Name}}')] }),
                  ],
                }),
              ],
            },
          ],
        })
      );
    },
    data: { Name: 'Vivek', Address: '12 MG Road, Pune', Subject: 'DBMS', Marks: '88', Grade: 'A', 'Inner Value': 'deep' },
    placeholders: ['Name', 'Address', 'Subject', 'Marks', 'Grade', 'Inner Value'],
    expect: ['Vivek', 'Spans two columns: 12 MG Road, Pune', 'Merged DBMS', 'Marks 88', 'Grade A', 'Inner: deep'],
    forbid: ['{{'],
  },
  {
    id: 'c05-headers-notes',
    title: 'Headers/footers (default, first, even), footnote, endnote, comment',
    build: async () => {
      const buf = await pack(
        new Document({
          evenAndOddHeaderAndFooters: true,
          comments: { children: [{ id: 0, author: 'Teacher', date: new Date(0), children: [p('Comment mentions {{Name}}')] }] },
          footnotes: { 1: { children: [p('Footnote: {{Footnote Text}}')] } },
          sections: [
            {
              properties: { titlePage: true },
              headers: {
                first: new Header({ children: [p('First header {{College}}')] }),
                default: new Header({ children: [p('Odd header {{College}}')] }),
                even: new Header({ children: [p('Even header {{Name}}')] }),
              },
              footers: {
                first: new Footer({ children: [p('First footer {{Session}}')] }),
                default: new Footer({ children: [new Paragraph({ children: [new TextRun('Page '), new TextRun({ children: [PageNumber.CURRENT] }), new TextRun(' {{Session}}')] })] }),
                even: new Footer({ children: [p('Even footer {{Session}}')] }),
              },
              children: [
                new Paragraph({ children: [new CommentRangeStart(0), new TextRun('Body {{Name}}'), new CommentRangeEnd(0), new TextRun({ children: [new CommentReference(0)] }), new FootnoteReferenceRun(1)] }),
                new Paragraph({ children: [new PageBreak()] }),
                p('Page two'),
                new Paragraph({ children: [new PageBreak()] }),
                p('Page three'),
              ],
            },
          ],
        })
      );
      // An endnote needs a reference in the body, or Word and LibreOffice drop it
      const zip = new PizZip(buf);
      const xml = zip.file('word/document.xml')!.asText();
      zip.file('word/document.xml', xml.replace('<w:t xml:space="preserve">Page two</w:t></w:r>', '<w:t xml:space="preserve">Page two</w:t></w:r><w:r><w:endnoteReference w:id="1"/></w:r>'));
      return addPart(
        zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }),
        'endnotes.xml',
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:endnotes ${W_NS}><w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote><w:endnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:endnote><w:endnote w:id="1"><w:p><w:r><w:t>Endnote: {{Endnote Text}}</w:t></w:r></w:p></w:endnote></w:endnotes>`,
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml'
      );
    },
    data: { Name: 'Gaurang', College: 'ABC Institute', Session: '2024-25', 'Footnote Text': 'see appendix', 'Endnote Text': 'thanks' },
    placeholders: ['Name', 'College', 'Session', 'Footnote Text', 'Endnote Text'],
    expect: ['First header ABC Institute', 'Odd header ABC Institute', 'Even header Gaurang', 'First footer 2024-25', 'Even footer 2024-25', 'Body Gaurang', 'Footnote: see appendix', 'Endnote: thanks'],
    // Comments are not printed and not part of the form
    forbid: ['{{College}}', '{{Session}}', '{{Footnote Text}}', '{{Endnote Text}}'],
    pdf: { minPages: 3, text: ['ABC Institute', 'Gaurang', '2024-25'] },
  },
  {
    id: 'c06-textbox',
    title: 'Text box: DrawingML (wps:txbx) with VML fallback in mc:AlternateContent; VML-only text box',
    build: async () => {
      const box = (text: string) => `<w:txbxContent><w:p><w:r><w:t>{{</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Box Title</w:t></w:r><w:r><w:t>}} ${text}</w:t></w:r></w:p></w:txbxContent>`;
      const shape = `<w:p><w:r><w:t xml:space="preserve">Before box {{Name}} </w:t></w:r><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="251659264" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>200000</wp:posOffset></wp:positionV><wp:extent cx="3000000" cy="800000"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="Text Box 1"/><wp:cNvGraphicFramePr/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3000000" cy="800000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln w="6350"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></wps:spPr><wps:txbx>${box('(modern)')}</wps:txbx><wps:bodyPr rot="0" vert="horz" wrap="square" lIns="91440" tIns="45720" rIns="91440" bIns="45720" anchor="t"><a:noAutofit/></wps:bodyPr></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype><v:shape id="Text Box 1" o:spid="_x0000_s1026" type="#_x0000_t202" style="position:absolute;margin-top:15.75pt;width:236.25pt;height:63pt;z-index:251659264" strokeweight=".5pt"><v:textbox>${box('(fallback)')}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r><w:r><w:t xml:space="preserve"> after box {{Name}}</w:t></w:r></w:p>`;
      const vmlOnly = `<w:p><w:r><w:pict><v:shape id="_x0000_s2000" type="#_x0000_t202" style="width:200pt;height:40pt"><v:textbox><w:txbxContent><w:p><w:r><w:t>VML box: {{Name}}</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`;
      return withRawBody(shape + vmlOnly, { after: [p('{{Name}} again after the boxes')] });
    },
    data: { Name: 'Asha', 'Box Title': 'Certificate of Merit' },
    placeholders: ['Name', 'Box Title'],
    expect: ['Before box Asha', 'after box Asha', 'Certificate of Merit (modern)', 'Certificate of Merit (fallback)', 'VML box: Asha', 'Asha again after the boxes'],
    forbid: ['{{', 'Box Title}}'],
    mammothSkips: ['Certificate of Merit (modern)'],
    // Viewers draw one of the two copies; LibreOffice draws the DrawingML one
    pdfSkips: ['Certificate of Merit (fallback)'],
    pdf: { text: ['Certificate of Merit', 'Asha'] },
  },
  {
    id: 'c07-lists-links-fields',
    title: 'Numbered and bulleted lists, hyperlink text, PAGE/DATE fields next to placeholders, simple field',
    build: async () => {
      const doc = new Document({
        numbering: {
          config: [
            { reference: 'num', levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.START }] },
            { reference: 'bul', levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.START }] },
          ],
        },
        sections: [
          {
            children: [
              new Paragraph({ numbering: { reference: 'num', level: 0 }, children: [new TextRun('Aim: {{Aim}}')] }),
              new Paragraph({ numbering: { reference: 'num', level: 0 }, children: [new TextRun('Apparatus: {{Apparatus}}')] }),
              new Paragraph({ numbering: { reference: 'bul', level: 0 }, children: [new TextRun('Bullet {{Name}}')] }),
              new Paragraph({ children: [new TextRun('Site: '), new ExternalHyperlink({ link: 'https://example.com', children: [new TextRun({ text: '{{Website}}', style: 'Hyperlink' })] })] }),
              new Paragraph({ children: [new TextRun('{{Name}} on page '), new TextRun({ children: [PageNumber.CURRENT] }), new TextRun(' of '), new TextRun({ children: [PageNumber.TOTAL_PAGES] })] }),
              new Paragraph('@@RAW@@'),
            ],
          },
        ],
      });
      const zip = new PizZip(await Packer.toBuffer(doc));
      const xml = zip.file('word/document.xml')!.asText();
      const field = `<w:p><w:r><w:t xml:space="preserve">Date: </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> DATE \\@ "dd/MM/yyyy" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>01/01/2024</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t xml:space="preserve"> by {{Name}}</w:t></w:r></w:p><w:p><w:fldSimple w:instr=" AUTHOR "><w:r><w:t>{{Author}}</w:t></w:r></w:fldSimple></w:p>`;
      zip.file('word/document.xml', xml.replace(/<w:p(?:\s[^>]*)?>(?:(?!<w:p[\s>])[\s\S])*?@@RAW@@[\s\S]*?<\/w:p>/, field));
      return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
    },
    data: { Aim: 'To verify Ohm’s law', Apparatus: 'Ammeter, voltmeter', Name: 'Kiran', Website: 'kiran.dev', Author: 'K. Rao' },
    mammothSkips: ['K. Rao'],
    placeholders: ['Aim', 'Apparatus', 'Name', 'Website', 'Author'],
    expect: ['Aim: To verify Ohm’s law', 'Apparatus: Ammeter, voltmeter', 'Bullet Kiran', 'kiran.dev', 'Kiran on page', 'by Kiran', 'K. Rao'],
    forbid: ['{{'],
  },
  {
    id: 'c08-images-sections',
    title: 'Image, page break, portrait + landscape sections, page borders',
    build: () =>
      pack(
        new Document({
          sections: [
            {
              properties: {
                page: {
                  borders: {
                    pageBorderTop: { style: BorderStyle.DOUBLE, size: 24, color: '1F4E79', space: 24 },
                    pageBorderBottom: { style: BorderStyle.DOUBLE, size: 24, color: '1F4E79', space: 24 },
                    pageBorderLeft: { style: BorderStyle.DOUBLE, size: 24, color: '1F4E79', space: 24 },
                    pageBorderRight: { style: BorderStyle.DOUBLE, size: 24, color: '1F4E79', space: 24 },
                  },
                },
              },
              children: [
                p('Portrait page for {{Name}}'),
                new Paragraph({ children: [new ImageRun({ type: 'png', data: makePng(300, 120), transformation: { width: 300, height: 120 } })] }),
                new Paragraph({ children: [new PageBreak()] }),
                p('Second portrait page {{Roll}}'),
              ],
            },
            {
              properties: { page: { size: { orientation: PageOrientation.LANDSCAPE } } },
              children: [p('Landscape section {{Name}}')],
            },
          ],
        })
      ),
    data: { Name: 'Meera', Roll: '42' },
    placeholders: ['Name', 'Roll'],
    expect: ['Portrait page for Meera', 'Second portrait page 42', 'Landscape section Meera'],
    forbid: ['{{'],
    pdf: { minPages: 3, landscapePage: true, text: ['Meera', 'Landscape section'] },
  },
  {
    id: 'c09-unicode-values',
    title: 'Hindi name and value, smart quotes, emoji, Arabic, long, multi-line, XML specials, braces in a value',
    build: () =>
      pack(
        new Document({
          sections: [
            {
              children: [
                p(`${HINDI_NAME}: {{${HINDI_NAME}}}`),
                p('Father’s name: {{Father’s Name}}'),
                p('Date of birth: {{Date of Birth}}'),
                p('Mood: {{Mood}}'),
                p('Arabic: {{Arabic}}'),
                p('Long: {{Long}}'),
                p('Address: {{Address}}'),
                p('Specials: {{Specials}}'),
                p('Tricky: {{Tricky}} and {{Other}}'),
              ],
            },
          ],
        })
      ),
    data: {
      [HINDI_NAME]: HINDI_VALUE,
      'Father’s Name': '“Ram” O’Neil',
      'Date of Birth': '01-02-2003',
      Mood: '🎉 पास 👍',
      Arabic: 'مرحبا بالعالم',
      Long: longValue,
      Address: 'Flat 4\nMG Road\r\nPune 411001',
      Specials: 'a < b && c > d "q" \'s\' ]]> <w:t>',
      Tricky: '{{Other}}',
      Other: 'OTHER',
    },
    placeholders: [HINDI_NAME, 'Father’s Name', 'Date of Birth', 'Mood', 'Arabic', 'Long', 'Address', 'Specials', 'Tricky', 'Other'],
    expect: [`${HINDI_NAME}: ${HINDI_VALUE}`, '“Ram” O’Neil', '01-02-2003', '🎉 पास 👍', 'مرحبا بالعالم', longValue, 'Flat 4', 'MG Road', 'Pune 411001', 'a < b && c > d "q" \'s\' ]]> <w:t>', 'Tricky: {{Other}} and OTHER'],
    forbid: ['{{Address}}', '{{Specials}}', `{{${HINDI_NAME}}}`, 'OTHER and OTHER'],
    pdf: { text: ['O’Neil', 'Pune 411001', '01-02-2003'] },
  },
  {
    id: 'c10a-no-placeholders',
    title: 'No placeholders at all',
    build: () => pack(new Document({ sections: [{ children: [p('Just a plain letter.'), p('Regards')] }] })),
    data: { Name: 'unused' },
    placeholders: [],
    keep: ['Just a plain letter.', 'Regards'],
  },
  {
    id: 'c10b-malformed-and-code',
    title: 'Unclosed {{Name, {{ }}, {Name}, {{{{x}}}}, lab-manual code with braces and JSX style={{...}}',
    build: () =>
      pack(
        new Document({
          sections: [
            {
              children: [
                p('Unclosed: {{Name'),
                p('Empty: {{ }}'),
                p('Single: {Name}'),
                p('Quad: {{{{x}}}}'),
                p('int main() { int a[] = {1, 2}; if (a[0]) { return 0; } }'),
                p("<div style={{ color: 'red' }}>{{Name}}</div>"),
                p('const o = {{a: 1}};'),
                p('Valid: {{Name}}'),
              ],
            },
          ],
        })
      ),
    data: { Name: 'Sana', x: 'X' },
    placeholders: ['Name', 'x'],
    expect: ['Valid: Sana', "<div style={{ color: 'red' }}>Sana</div>"],
    keep: ['Unclosed: {{Name', 'Empty: {{ }}', 'Single: {Name}', 'int main() { int a[] = {1, 2}; if (a[0]) { return 0; } }', 'const o = {{a: 1}};'],
  },
  {
    id: 'c10c-docm-renamed',
    title: 'Macro-enabled document (.docm) renamed to .docx',
    build: async () => {
      const zip = new PizZip(await pack(new Document({ sections: [{ children: [p('Macro doc {{Name}}')] }] })));
      const ct = zip.file('[Content_Types].xml')!.asText();
      zip.file('[Content_Types].xml', ct.replace('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml', 'application/vnd.ms-word.document.macroEnabled.main+xml').replace('</Types>', '<Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>'));
      zip.file('word/vbaProject.bin', Buffer.from('fake vba project'));
      const rels = zip.file('word/_rels/document.xml.rels')!.asText();
      zip.file('word/_rels/document.xml.rels', rels.replace('</Relationships>', '<Relationship Id="rIdVba" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/></Relationships>'));
      return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
    },
    data: { Name: 'Macro User' },
    placeholders: ['Name'],
    expect: ['Macro doc Macro User'],
  },
  {
    id: 'c10d-dotx-renamed',
    title: 'Word template (.dotx) renamed to .docx',
    build: async () => {
      const zip = new PizZip(await pack(new Document({ sections: [{ children: [p('Template doc {{Name}}')] }] })));
      const ct = zip.file('[Content_Types].xml')!.asText();
      zip.file('[Content_Types].xml', ct.replace('wordprocessingml.document.main+xml', 'wordprocessingml.template.main+xml'));
      return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
    },
    data: { Name: 'Dot User' },
    placeholders: ['Name'],
    expect: ['Template doc Dot User'],
  },
  {
    id: 'c10e-doc-word97',
    title: 'Word 97-2003 .doc (OLE compound file) renamed to .docx',
    // Header of a compound file followed by the WordDocument stream name, as in every .doc
    build: async () => Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(504), Buffer.from('WordDocument', 'utf16le'), Buffer.alloc(1024)]),
    data: { Name: 'x' },
    error: /Word 97-2003 \(\.doc\)/,
  },
  {
    id: 'c10f-encrypted',
    title: 'Password-protected .docx (compound file with EncryptedPackage)',
    build: async () =>
      Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(504), Buffer.from('EncryptionInfo', 'utf16le'), Buffer.alloc(16), Buffer.from('EncryptedPackage', 'utf16le'), Buffer.alloc(1024)]),
    data: { Name: 'x' },
    error: /password/i,
  },
  {
    id: 'c10g-corrupt-zip',
    title: 'Corrupt zip (a real docx cut in half)',
    build: async () => {
      const full = await pack(new Document({ sections: [{ children: [p('{{Name}}')] }] }));
      return full.subarray(0, Math.floor(full.length / 2));
    },
    data: { Name: 'x' },
    error: /corrupt|damaged|not a valid/i,
  },
  {
    id: 'c10h-big-images',
    title: '~15 MB docx with large incompressible images (performance)',
    build: () =>
      pack(
        new Document({
          sections: [
            {
              children: [
                p('Big file for {{Name}}'),
                ...[0, 1, 2].map((i) => new Paragraph({ children: [new ImageRun({ type: 'png', data: makePng(1300 + i, 1300, true), transformation: { width: 400, height: 400 } })] })),
                p('End {{Name}}'),
              ],
            },
          ],
        })
      ),
    data: { Name: 'Heavy' },
    placeholders: ['Name'],
    expect: ['Big file for Heavy', 'End Heavy'],
  },
  {
    id: 'c10i-content-controls',
    title: 'Content controls (w:sdt, inline and block) holding placeholders, one bound to customXml',
    build: async () => {
      const body =
        `<w:sdt><w:sdtPr><w:alias w:val="Student"/><w:tag w:val="student"/><w:id w:val="101"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t>Block control: {{Name}}</w:t></w:r></w:p></w:sdtContent></w:sdt>` +
        `<w:p><w:r><w:t xml:space="preserve">Inline control: </w:t></w:r><w:sdt><w:sdtPr><w:id w:val="102"/><w:showingPlcHdr/></w:sdtPr><w:sdtContent><w:r><w:t>{{Roll}}</w:t></w:r></w:sdtContent></w:sdt></w:p>` +
        `<w:p><w:sdt><w:sdtPr><w:id w:val="103"/><w:dataBinding w:xpath="/root/college" w:storeItemID="{11111111-2222-3333-4444-555555555555}"/><w:text/></w:sdtPr><w:sdtContent><w:r><w:t>{{College}}</w:t></w:r></w:sdtContent></w:sdt></w:p>`;
      const zip = new PizZip(await withRawBody(body));
      zip.file('customXml/item1.xml', '<root><college>{{College}}</college></root>');
      zip.file('customXml/itemProps1.xml', '<?xml version="1.0" encoding="UTF-8" standalone="no"?><ds:datastoreItem ds:itemID="{11111111-2222-3333-4444-555555555555}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs/></ds:datastoreItem>');
      zip.file('customXml/_rels/item1.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="itemProps1.xml"/></Relationships>');
      const rels = zip.file('word/_rels/document.xml.rels')!.asText();
      zip.file('word/_rels/document.xml.rels', rels.replace('</Relationships>', '<Relationship Id="rIdCx" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/></Relationships>'));
      const ct = zip.file('[Content_Types].xml')!.asText();
      zip.file('[Content_Types].xml', ct.replace('</Types>', '<Override PartName="/customXml/itemProps1.xml" ContentType="application/vnd.openxmlformats-officedocument.customXmlProperties+xml"/></Types>'));
      return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
    },
    data: { Name: 'Control User', Roll: '77', College: 'XYZ College' },
    placeholders: ['Name', 'Roll', 'College'],
    expect: ['Block control: Control User', 'Inline control: 77', 'XYZ College'],
    forbid: ['{{'],
  },
  {
    id: 'c10j-textbox-split-xml-space',
    title: 'Self-closing w:t, empty runs, run with only w:br, {{ spaces inside }}',
    build: () =>
      withRawBody(
        `<w:p><w:r><w:t xml:space="preserve"/></w:r><w:r><w:t xml:space="preserve">Hello {{Name}}</w:t></w:r><w:r><w:br/></w:r><w:r><w:t/></w:r><w:r><w:t>Next line {{Roll}}</w:t></w:r></w:p>` +
          `<w:p><w:r><w:t xml:space="preserve"/></w:r><w:r><w:t>Split after empty: {{</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve"/></w:r><w:r><w:t>Name}}</w:t></w:r></w:p>` +
          `<w:p><w:r><w:t>{{ Spaced Name }}</w:t></w:r></w:p>`
      ),
    data: { Name: 'Zed', Roll: '9', 'Spaced Name': 'Spacy' },
    placeholders: ['Name', 'Roll', 'Spaced Name'],
    expect: ['Hello Zed', 'Next line 9', 'Split after empty: Zed', 'Spacy'],
    forbid: ['{{'],
  },
];
