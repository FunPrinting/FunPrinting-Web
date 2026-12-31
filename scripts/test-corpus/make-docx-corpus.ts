/**
 * Writes the .docx template corpus to scripts/test-corpus/out (git-ignored), adds files made by
 * other producers, fills every template and checks the result.
 *
 *   LIBREOFFICE_PATH=/Applications/LibreOffice.app/Contents/MacOS/soffice node scripts/test-corpus/make-docx-corpus.ts
 *
 * Producers: the `docx` library (Word-like XML), LibreOffice (round trip of the docx-library
 * files, and HTML import), macOS textutil (HTML import). Also a real Word 97 .doc and, when
 * LibreOffice can write it, a password-protected .docx. Then run convert-check.mjs for PDFs.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { corpusCases, type CorpusCase } from './cases.ts';
import { checkFilled } from './checks.ts';
import { extractPlaceholders, fillDocxTemplate } from '../../src/lib/docxProcessor.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'out');
const soffice = process.env.LIBREOFFICE_PATH || 'soffice';
fs.rmSync(out, { recursive: true, force: true });
for (const d of ['', 'source', 'filled', 'tmp']) fs.mkdirSync(path.join(out, d), { recursive: true });

/** Converts with LibreOffice in a throwaway profile; returns the output path. */
function lo(input: string, to: string, ext: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-corpus-'));
  execFileSync(soffice, ['--headless', '--norestore', `-env:UserInstallation=file://${dir}/profile`, '--convert-to', to, '--outdir', dir, input], { stdio: 'pipe', timeout: 120_000 });
  const produced = path.join(dir, `${path.basename(input).replace(/\.[^.]+$/, '')}.${ext}`);
  if (!fs.existsSync(produced)) throw new Error(`LibreOffice wrote nothing for ${input}`);
  return produced;
}

type Entry = Omit<CorpusCase, 'build'> & { producer: string; file: string; extracted?: string[]; problems?: string[]; error?: RegExp | string; fillMs?: number; bytes?: number };
const entries: Entry[] = [];
const sources = new Map<string, Buffer>();

for (const c of corpusCases) {
  const buf = await c.build();
  sources.set(c.id, buf);
  const file = path.join(out, 'source', `${c.id}.docx`);
  fs.writeFileSync(file, buf);
  entries.push({ ...c, producer: 'docx library', file });
}

// LibreOffice round trip: the same templates saved by LibreOffice Writer
for (const id of ['c01-plain', 'c02-split-runs', 'c04-tables', 'c05-headers-notes', 'c06-textbox', 'c07-lists-links-fields', 'c08-images-sections', 'c09-unicode-values', 'c10b-malformed-and-code', 'c10i-content-controls']) {
  const c = corpusCases.find((x) => x.id === id)!;
  const src = path.join(out, 'tmp', `lo-${id}.docx`);
  fs.copyFileSync(path.join(out, 'source', `${id}.docx`), src);
  // Writing "docx" onto a .docx input needs another name: go through .odt first, as a Writer user would save
  const odt = lo(src, 'odt', 'odt');
  const file = path.join(out, 'source', `lo-${id}.docx`);
  fs.copyFileSync(lo(odt, 'docx:MS Word 2007 XML', 'docx'), file);
  const meta: Omit<CorpusCase, 'build'> & { build?: unknown } = { ...c };
  delete meta.build;
  if (id === 'c06-textbox') {
    // LibreOffice writes the VML fallback from its own copy of the box, and turns the VML-only box into DrawingML
    meta.expect = meta.expect!.filter((t) => !t.includes('(fallback)'));
    meta.mammothSkips = [...(meta.mammothSkips ?? []), 'VML box: Asha'];
  }
  entries.push({ ...meta, id: `lo-${id}`, title: `${c.title} (saved by LibreOffice)`, producer: 'LibreOffice 25.8', file });
}

// HTML typed by a user, imported by LibreOffice and by macOS textutil (Apple's writer)
const html = `<html><head><meta charset="utf-8"></head><body>
<h1>Lab record of {{Full Name}}</h1>
<p>Student: <b>{{</b><i>Full</i> Name}}</p>
<p>Roll: <span style="color:red">{{Roll</span> Number}}</p>
<table border="1"><tr><td>Subject</td><td>{{Subject}}</td></tr><tr><td colspan="2">Remarks: {{Remarks}}</td></tr></table>
<ul><li>Item {{Item}}</li></ul>
<p>${'नाम'}: {{नाम}}</p>
<pre>for (int i = 0; i &lt; n; i++) { sum += a[i]; }</pre>
</body></html>`;
const htmlCase = {
  data: { 'Full Name': 'Ishaan Verma', 'Roll Number': 'CS-9', Subject: 'Networks', Remarks: 'Good & neat', Item: 'one', नाम: 'ईशान' },
  placeholders: ['Full Name', 'Roll Number', 'Subject', 'Remarks', 'Item', 'नाम'],
  expect: ['Lab record of Ishaan Verma', 'Student: Ishaan Verma', 'Roll: CS-9', 'Networks', 'Remarks: Good & neat', 'Item one', 'नाम: ईशान'],
  keep: ['for (int i = 0; i < n; i++) { sum += a[i]; }'],
  forbid: ['{{'],
  pdf: { text: ['Ishaan Verma', 'CS-9', 'Networks'] },
};
const htmlFile = path.join(out, 'tmp', 'typed.html');
fs.writeFileSync(htmlFile, html);
{
  const file = path.join(out, 'source', 'lo-html.docx');
  fs.copyFileSync(lo(htmlFile, 'docx:MS Word 2007 XML', 'docx'), file);
  entries.push({ id: 'lo-html', title: 'HTML (split formatting, table, list, Hindi, code) imported by LibreOffice', producer: 'LibreOffice 25.8', file, ...htmlCase });
}
try {
  const file = path.join(out, 'source', 'textutil-html.docx');
  execFileSync('textutil', ['-convert', 'docx', htmlFile, '-output', file], { stdio: 'pipe' });
  entries.push({ id: 'textutil-html', title: 'Same HTML converted by macOS textutil', producer: 'macOS textutil', file, ...htmlCase });
} catch (e) {
  console.warn('textutil unavailable:', (e as Error).message);
}

// A real Word 97-2003 file, renamed to .docx
{
  const file = path.join(out, 'source', 'real-word97-renamed.docx');
  fs.copyFileSync(lo(path.join(out, 'source', 'c01-plain.docx'), 'doc:MS Word 97', 'doc'), file);
  entries.push({ id: 'real-word97', title: 'Real .doc written by LibreOffice, renamed to .docx', producer: 'LibreOffice 25.8', file, data: { Name: 'x' }, error: /Word 97-2003 \(\.doc\)/ });
}
// A real password-protected .docx (LibreOffice writes Agile encryption with this filter option)
try {
  const file = path.join(out, 'source', 'real-encrypted.docx');
  const src = path.join(out, 'tmp', 'enc-src.odt');
  fs.copyFileSync(lo(path.join(out, 'source', 'c01-plain.docx'), 'odt', 'odt'), src);
  fs.copyFileSync(lo(src, 'docx:MS Word 2007 XML:{"EncryptionPassword":{"type":"string","value":"secret"}}', 'docx'), file);
  // LibreOffice 25.8 ignores the option from the command line and writes a normal zip
  if (fs.readFileSync(file).readUInt32BE(0) !== 0xd0cf11e0) throw new Error('LibreOffice did not encrypt the file');
  entries.push({ id: 'real-encrypted', title: 'Real password-protected .docx (LibreOffice, password "secret")', producer: 'LibreOffice 25.8', file, data: { Name: 'x' }, error: /password/i });
} catch (e) {
  console.warn('could not write an encrypted docx:', (e as Error).message);
}

// Fill and check
for (const e of entries) {
  const input = fs.readFileSync(e.file);
  e.bytes = input.length;
  try {
    e.extracted = await extractPlaceholders(input);
    const started = performance.now();
    const filled = await fillDocxTemplate(input, e.data);
    e.fillMs = Math.round(performance.now() - started);
    fs.writeFileSync(path.join(out, 'filled', `${e.id}.docx`), filled);
    e.problems = e.error ? [`expected an error ${e.error}, but it filled`] : await checkFilled(e as CorpusCase, input, filled);
    const want = [...(e.placeholders ?? [])].sort();
    const got = [...e.extracted].sort();
    if (JSON.stringify(want) !== JSON.stringify(got)) e.problems.push(`placeholders: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
  } catch (err) {
    const msg = (err as Error).message;
    e.problems = e.error && (e.error as RegExp).test(msg) ? [] : [`threw: ${msg}`];
    e.extracted = e.extracted ?? [];
    (e as Entry & { message?: string }).message = msg;
  }
}

fs.writeFileSync(
  path.join(out, 'manifest.json'),
  JSON.stringify(entries.map((e) => ({ ...e, error: e.error ? String(e.error) : undefined, file: path.relative(out, e.file) })), null, 2)
);
fs.rmSync(path.join(out, 'tmp'), { recursive: true, force: true });
let failed = 0;
for (const e of entries) {
  const ok = !e.problems?.length;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${e.id.padEnd(34)} ${e.producer.padEnd(16)} ${String(e.bytes).padStart(9)} B ${e.fillMs ?? '-'} ms ${ok ? '' : JSON.stringify(e.problems)}`);
}
console.log(`\n${entries.length - failed}/${entries.length} ok. Files: ${out}`);
process.exitCode = failed ? 1 : 0;
