import { describe, expect, it } from 'vitest';
import PizZip from 'pizzip';
import { Document, Header, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';
import { detectEngine, extractFields, getEngine, TemplateSyntaxError } from '@/lib/templateEngines';
import { checkPhoto, fillPhotos, photoSize } from '@/lib/templateEngines/photos';
import { fieldsOf, mergeFields, templateFieldsSchema, validateFieldValues, type TemplateField } from '@/lib/templateFields';
import { makePng } from '../../../scripts/test-corpus/cases';
import { storyText } from '../../../scripts/test-corpus/checks';

const adv = getEngine('docxtemplater');
const classic = getEngine('classic');
const p = (...runs: Array<string | TextRun>) => new Paragraph({ children: runs.map((r) => (typeof r === 'string' ? new TextRun(r) : r)) });
const cell = (text: string) => new TableCell({ children: [p(text)], width: { size: 3000, type: WidthType.DXA } });
const docOf = (children: Array<Paragraph | Table>, header?: Paragraph[]) =>
  Packer.toBuffer(new Document({ sections: [{ ...(header ? { headers: { default: new Header({ children: header }) } } : {}), children }] }));
const body = (buf: Buffer) => storyText(buf, /^word\/document\.xml$/);
const rowsOf = (buf: Buffer) => (new PizZip(buf).file('word/document.xml')!.asText().match(/<w:tr[\s>]/g) ?? []).length;

const experiments = [
  { No: '1', Title: 'Ohm’s law' },
  { No: '2', Title: 'Kirchhoff' },
  { No: '3', Title: 'Thevenin' },
];

describe('Advanced engine (docxtemplater core)', () => {
  it('repeats a table row for each list item', async () => {
    const input = await docOf([
      p('Lab file of {{Name}}'),
      new Table({ rows: [new TableRow({ children: [cell('No'), cell('Title')] }), new TableRow({ children: [cell('{{#Experiments}}{{No}}'), cell('{{Title}}{{/Experiments}}')] })] }),
    ]);
    expect(detectEngine(input)).toBe('docxtemplater');
    const fields = await adv.extract(input);
    expect(fields).toEqual([
      { name: 'Name', label: 'Name', type: 'text', required: true },
      { name: 'Experiments', label: 'Experiments', type: 'list', required: true, fields: [
        { name: 'No', label: 'No', type: 'text', required: true },
        { name: 'Title', label: 'Title', type: 'text', required: true },
      ] },
    ]);
    const out = await adv.fill(input, { name: 'Riya', experiments });
    expect(rowsOf(out)).toBe(1 + experiments.length);
    const text = body(out);
    for (const e of experiments) expect(text).toContain(e.Title);
    expect(text).toContain('Lab file of Riya');
    expect(text).not.toContain('{{');
  });

  it('repeats paragraphs, dropping the paragraphs that only hold the tags', async () => {
    const input = await docOf([p('Items:'), p('{{#Items}}'), p('- {{Item}}'), p('{{/Items}}'), p('End')]);
    const out = await adv.fill(input, { Items: [{ Item: 'Pen' }, { Item: 'Ink' }] });
    expect(body(out).split('\n')).toEqual(['Items:', '- Pen', '- Ink', 'End']);
  });

  it('fills a nested list and reads an outer field inside the list', async () => {
    const input = await docOf([p('{{#Units}}Unit {{Unit}} ({{College}}):{{#Topics}} [{{Topic}}]{{/Topics}}{{/Units}}'), p('{{College}}')]);
    const fields = await adv.extract(input);
    expect(fields.map((f) => f.name)).toEqual(['Units', 'College']);
    const units = fields[0];
    expect(units.fields!.map((f) => [f.name, f.type])).toEqual([['Unit', 'text'], ['Topics', 'list']]);
    expect(units.fields![1].fields!.map((f) => f.name)).toEqual(['Topic']);
    const out = await adv.fill(input, { College: 'IIT', Units: [{ Unit: '1', Topics: [{ Topic: 'a' }, { Topic: 'b' }] }, { Unit: '2', Topics: [] }] });
    expect(body(out)).toContain('Unit 1 (IIT): [a] [b]Unit 2 (IIT):');
  });

  it('shows one of two versions with a yes/no field and its inverse', async () => {
    const input = await docOf([p('{{#Girls}}Girls’ hostel, {{Block}}{{/Girls}}{{^Girls}}Boys’ hostel{{/Girls}}')]);
    const fields = await adv.extract(input);
    expect(fields).toEqual([
      { name: 'Girls', label: 'Girls', type: 'yesno', required: false },
      { name: 'Block', label: 'Block', type: 'text', required: true },
    ]);
    expect(body(await adv.fill(input, { Girls: true, Block: 'B' }))).toBe('Girls’ hostel, B');
    expect(body(await adv.fill(input, { Girls: false }))).toBe('Boys’ hostel');
  });

  it('finds loop tags split over runs with different formatting', async () => {
    const input = await docOf([
      p('{{', new TextRun({ text: '#Exp', bold: true }), new TextRun({ text: 'eriments}}', italics: true }), '{{', new TextRun({ text: 'Title', bold: true }), '}}; ', '{{/', 'Experiments', '}}'),
    ]);
    expect(detectEngine(input)).toBe('docxtemplater');
    expect((await adv.extract(input))[0]).toMatchObject({ name: 'Experiments', type: 'list' });
    expect(body(await adv.fill(input, { Experiments: experiments }))).toBe('Ohm’s law; Kirchhoff; Thevenin; ');
  });

  it('fills a list in the header', async () => {
    const input = await docOf([p('Body {{Name}}')], [p('{{#Authors}}{{Author}} {{/Authors}}')]);
    expect((await adv.extract(input)).map((f) => f.name).sort()).toEqual(['Authors', 'Name']);
    const out = await adv.fill(input, { Name: 'x', Authors: [{ Author: 'A' }, { Author: 'B' }] });
    expect(storyText(out, /^word\/header\d*\.xml$/)).toContain('A B');
  });

  it('accepts Hindi names and names with spaces, matching keys ignoring case', async () => {
    const input = await docOf([p('{{पूरा नाम}} / {{ Roll  Number }}'), p('{{#प्रयोग}}{{नाम}},{{/प्रयोग}}')]);
    const fields = await adv.extract(input);
    expect(fields.map((f) => f.name)).toEqual(['पूरा नाम', 'Roll Number', 'प्रयोग']);
    const out = await adv.fill(input, { 'पूरा नाम': 'रिया', 'roll number': '42', 'प्रयोग': [{ 'नाम': 'एक' }, { 'नाम': 'दो' }] });
    expect(body(out)).toBe('रिया / 42\nएक,दो,');
  });

  it('refuses an unclosed or mismatched list with the problems listed', async () => {
    const unclosed = await docOf([p('{{#Experiments}}{{Title}}')]);
    const e1 = await adv.extract(unclosed).catch((e) => e);
    expect(e1).toBeInstanceOf(TemplateSyntaxError);
    expect(e1.problems).toEqual(['"{{#Experiments}}" has no closing "{{/Experiments}}".']);
    await expect(adv.fill(unclosed, {})).rejects.toBeInstanceOf(TemplateSyntaxError);
    const mismatched = await docOf([p('{{#A}}x{{/B}}')]);
    const e2 = await adv.extract(mismatched).catch((e) => e);
    expect(e2.problems.join(' ')).toMatch(/"\{\{#A\}\}" is closed by "\{\{\/B\}\}"/);
  });

  it('leaves missing values blank', async () => {
    const input = await docOf([p('Name: {{Name}}.{{#List}}x{{/List}}{{#Flag}}y{{/Flag}}')]);
    expect(body(await adv.fill(input, {}))).toBe('Name: .');
  });

  it('refuses raw XML tags', async () => {
    const input = await docOf([p('{{@Raw}}')]);
    await expect(adv.extract(input)).rejects.toThrow(/not supported/);
  });

  it('strips characters XML forbids and keeps line breaks', async () => {
    const input = await docOf([p('{{A}}')]);
    const out = await adv.fill(input, { A: 'x\u0001y\nz' });
    expect(body(out)).toBe('xy\nz');
  });

  it('suggests Standard for fields-only documents', async () => {
    expect(detectEngine(await docOf([p('{{Name}}')]))).toBe('classic');
  });
});

async function photoDoc(): Promise<Buffer> {
  return docOf([
    p('{{Name}}'),
    new Paragraph({ children: [new ImageRun({ type: 'png', data: makePng(40, 40), transformation: { width: 100, height: 100 }, altText: { name: 'pic', description: '{{Photo}}', title: 'Photo' } })] }),
    new Paragraph({ children: [new ImageRun({ type: 'png', data: makePng(20, 20), transformation: { width: 50, height: 50 }, altText: { name: 'logo', description: 'College logo', title: 'Logo' } })] }),
  ]);
}

describe('photo fields', () => {
  it('finds the picture with {{Photo}} alt text, in both engines', async () => {
    const input = await photoDoc();
    for (const e of ['classic', 'docxtemplater']) {
      expect(await extractFields(e, input)).toEqual([
        { name: 'Name', label: 'Name', type: 'text', required: true },
        { name: 'Photo', label: 'Photo', type: 'photo', required: true },
      ]);
    }
  });

  it('puts the photo in, cropped to the placeholder, leaving other pictures alone', async () => {
    const input = await photoDoc();
    const photo = makePng(200, 100); // twice as wide as the square placeholder
    for (const e of ['classic', 'docxtemplater'] as const) {
      const out = fillPhotos(await getEngine(e).fill(input, { Name: 'Riya' }), { photo });
      const zip = new PizZip(out);
      const xml = zip.file('word/document.xml')!.asText();
      const rels = zip.file('word/_rels/document.xml.rels')!.asText();
      const drawings = xml.match(/<w:drawing>[\s\S]*?<\/w:drawing>/g)!;
      const embedOf = (d: string) => /r:embed="([^"]+)"/.exec(d)![1];
      const targetOf = (id: string) => new RegExp(`Id="${id}"[^>]*Target="([^"]+)"`).exec(rels)?.[1] ?? new RegExp(`Target="([^"]+)"[^>]*Id="${id}"`).exec(rels)![1];
      const target = targetOf(embedOf(drawings[0]));
      expect(Buffer.from(zip.file(`word/${target}`)!.asUint8Array()).equals(photo)).toBe(true);
      expect(drawings[0]).toContain('<a:srcRect l="25000" r="25000"/>');
      expect(targetOf(embedOf(drawings[1]))).not.toBe(target);
      expect(zip.file('[Content_Types].xml')!.asText()).toMatch(/Extension="png"/);
      expect(body(out)).toContain('Riya');
    }
  });

  it('checks photos by content and size', () => {
    expect(checkPhoto(makePng(3, 2))).toEqual({ kind: 'png', width: 3, height: 2 });
    expect(() => checkPhoto(Buffer.from('GIF89a......................'))).toThrow(/JPEG or PNG/);
    expect(() => checkPhoto(Buffer.alloc(5 * 1024 * 1024 + 1, 0xff))).toThrow(/5 MB/);
    // Minimal JPEG header: SOI, APP0, SOF0 (height 7, width 9)
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x07, 0x00, 0x09, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
    expect(photoSize(jpeg)).toEqual({ width: 9, height: 7 });
  });
});

describe('field checks', () => {
  const fields: TemplateField[] = [
    { name: 'Name', label: 'Name', type: 'text', required: true, pattern: '[A-Za-z ]+' },
    { name: 'Age', label: 'Age', type: 'number', required: false },
    { name: 'Dob', label: 'Date of birth', type: 'date', required: false },
    { name: 'Branch', label: 'Branch', type: 'dropdown', required: true, options: ['CSE', 'ECE'] },
    { name: 'Girls', label: 'Girls', type: 'yesno', required: false },
    { name: 'Rows', label: 'Rows', type: 'list', required: true, fields: [{ name: 'Title', label: 'Title', type: 'text', required: true }] },
    { name: 'Photo', label: 'Photo', type: 'photo', required: false },
  ];
  const ours = (u: string) => u.startsWith('https://files.test/');
  it('accepts good data and converts it for filling', () => {
    const r = validateFieldValues(fields, { name: 'Riya', Age: 20, Dob: '2005-03-09', Branch: 'CSE', Girls: 'yes', Rows: [{ title: 'a' }], Photo: 'https://files.test/p.png', extra: 'dropped' }, ours);
    expect(r.errors).toEqual([]);
    expect(r.data).toEqual({ Name: 'Riya', Age: '20', Dob: '09/03/2005', Branch: 'CSE', Girls: true, Rows: [{ Title: 'a' }], Photo: 'https://files.test/p.png' });
  });
  it('lists every problem', () => {
    const r = validateFieldValues(fields, { Name: 'R2', Age: 'x', Dob: '9/3/2005', Branch: 'ME', Girls: 'maybe', Rows: Array.from({ length: 51 }, () => ({ Title: { x: 1 } })), Photo: 'https://evil.test/p.png' }, ours);
    expect(r.errors).toEqual(expect.arrayContaining([
      'Name is not in the expected format',
      'Age: enter a number',
      'Date of birth: enter a date',
      'Branch: choose one of the options',
      'Girls: choose yes or no',
      'Rows: at most 50 rows',
      'Rows row 1: Title: expected text',
      'Photo: upload the photo again',
    ]));
    expect(validateFieldValues(fields, {}, ours).errors).toEqual(['Name is required', 'Branch is required', 'Rows: add at least one row']);
  });
  it('derives fields for older templates and keeps creator edits on re-read', () => {
    expect(fieldsOf({ formSchema: [{ key: 'A', label: 'Aa', type: 'textarea', required: false }] })).toEqual([{ name: 'A', label: 'Aa', type: 'longtext', required: false }]);
    expect(fieldsOf({ placeholders: ['B'] })).toEqual([{ name: 'B', label: 'B', type: 'text', required: true }]);
    const merged = mergeFields([{ name: 'A', label: 'A', type: 'text', required: true }, { name: 'L', label: 'L', type: 'list', required: true, fields: [] }], [{ name: 'a', label: 'Full name', type: 'longtext', required: false, help: 'h' }, { name: 'L', label: 'L', type: 'text', required: true }]);
    expect(merged).toEqual([{ name: 'A', label: 'Full name', type: 'longtext', required: false, help: 'h' }, { name: 'L', label: 'L', type: 'list', required: true, fields: [] }]);
  });
  it('validates the creator’s field list', () => {
    expect(templateFieldsSchema.safeParse([{ name: 'A', type: 'dropdown' }]).success).toBe(false);
    expect(templateFieldsSchema.safeParse([{ name: 'A' }, { name: 'a' }]).success).toBe(false);
    expect(templateFieldsSchema.safeParse([{ name: 'A', pattern: '(' }]).success).toBe(false);
    expect(templateFieldsSchema.parse([{ name: 'A', type: 'list', fields: [{ name: 'B' }] }])).toEqual([{ name: 'A', label: 'A', type: 'list', required: true, fields: [{ name: 'B', label: 'B', type: 'text', required: true }] }]);
  });
});
