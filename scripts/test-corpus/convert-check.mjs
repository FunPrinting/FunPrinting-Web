/**
 * Converts every filled corpus document to PDF with LibreOffice, the way
 * src/lib/libreoffice.ts does, and checks the PDF with pdfjs-dist: it opens, the page
 * count is sane, a landscape section stays landscape, and the filled values are in the text.
 * Not part of CI (needs LibreOffice). Run make-docx-corpus.ts first.
 *
 *   LIBREOFFICE_PATH=/Applications/LibreOffice.app/Contents/MacOS/soffice node scripts/test-corpus/convert-check.mjs [--png]
 *
 * --png also renders page 1 of a few PDFs to PNG (out/png) for a look.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'out');
const soffice = process.env.LIBREOFFICE_PATH || 'soffice';
const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
fs.mkdirSync(path.join(out, 'pdf'), { recursive: true });

async function toPdf(input, to = 'pdf') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-lo-'));
  try {
    fs.copyFileSync(input, path.join(dir, 'input.docx'));
    const started = Date.now();
    await run(soffice, ['--headless', '--norestore', `-env:UserInstallation=file://${dir}/profile`, '--convert-to', to, '--outdir', dir, path.join(dir, 'input.docx')], { timeout: 90_000 });
    return { buf: fs.readFileSync(path.join(dir, `input.${to.split(':')[0]}`)), ms: Date.now() - started };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const norm = (s) => s.normalize('NFC').replace(/\s+/g, ' ');
const results = [];
for (const e of manifest) {
  const filled = path.join(out, 'filled', `${e.id}.docx`);
  if (!fs.existsSync(filled)) {
    results.push({ id: e.id, pdf: 'n/a (refused before filling)' });
    continue;
  }
  const r = { id: e.id, problems: [], notes: [] };
  try {
    const { buf, ms } = await toPdf(filled);
    r.ms = ms;
    fs.writeFileSync(path.join(out, 'pdf', `${e.id}.pdf`), buf);
    const pdf = await getDocument({ data: new Uint8Array(buf), useSystemFonts: true, verbosity: 0 }).promise;
    r.pages = pdf.numPages;
    let text = '';
    let landscape = 0;
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const vp = page.getViewport({ scale: 1 });
      if (vp.width > vp.height) landscape++;
      const tc = await page.getTextContent();
      text += tc.items.map((it) => ('str' in it ? it.str + (it.hasEOL ? ' ' : '') : '')).join('') + ' ';
    }
    r.landscapePages = landscape;
    if (e.pdf?.minPages && pdf.numPages < e.pdf.minPages) r.problems.push(`pages ${pdf.numPages} < ${e.pdf.minPages}`);
    if (pdf.numPages > 60) r.problems.push(`suspicious page count ${pdf.numPages}`);
    if (e.pdf?.landscapePage && !landscape) r.problems.push('landscape section lost');
    const t = norm(text);
    const tNoSpace = t.replace(/ /g, '');
    const wanted = [...(e.pdf?.text ?? []), ...(e.expect ?? []).filter((s) => s.length < 60)].filter((s) => !(e.pdfSkips ?? []).includes(s));
    for (const s of wanted) {
      if (t.includes(norm(s)) || tNoSpace.includes(norm(s).replace(/ /g, ''))) continue;
      // pdfjs extracts Devanagari/Arabic with reordered or split glyphs; record, don't fail
      if (/[\u0900-\u097F\u0600-\u06FF]|\p{Extended_Pictographic}/u.test(s)) r.notes.push(`complex script not found verbatim: ${s}`);
      else r.problems.push(`PDF misses ${JSON.stringify(s)}`);
    }
    if (/\{\{[^{}]*\}\}/.test(t) && !(e.keep ?? []).some((k) => k.includes('{{')) && !(e.expect ?? []).some((k) => k.includes('{{'))) r.problems.push('PDF shows a {{placeholder}}');
  } catch (err) {
    r.problems.push(`conversion failed: ${err.message}`);
  }
  results.push(r);
  console.log(`${r.problems.length ? 'FAIL' : 'ok  '} ${e.id.padEnd(34)} pages=${r.pages ?? '-'} landscape=${r.landscapePages ?? '-'} ${r.ms ?? '-'} ms ${r.problems.join('; ')} ${r.notes.length ? '(notes: ' + r.notes.join('; ') + ')' : ''}`);
}
fs.writeFileSync(path.join(out, 'convert-results.json'), JSON.stringify(results, null, 2));

if (process.argv.includes('--png')) {
  fs.mkdirSync(path.join(out, 'png'), { recursive: true });
  for (const id of ['c06-textbox', 'c09-unicode-values', 'lo-html', 'c08-images-sections']) {
    const f = path.join(out, 'filled', `${id}.docx`);
    if (!fs.existsSync(f)) continue;
    const { buf } = await toPdf(f, 'png');
    fs.writeFileSync(path.join(out, 'png', `${id}.png`), buf);
  }
  console.log(`PNGs: ${path.join(out, 'png')}`);
}
const failed = results.filter((r) => r.problems?.length).length;
console.log(`\n${results.length - failed}/${results.length} ok`);
process.exitCode = failed ? 1 : 0;
