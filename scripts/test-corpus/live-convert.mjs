/**
 * LibreOffice PDF check of the filled live templates (after src/lib/__tests__/liveTemplates.test.ts).
 * Converts the original and the filled file, compares page counts, checks the filled values
 * are in the PDF text and renders page 1 of each filled PDF to PNG.
 *
 *   LIBREOFFICE_PATH=/Applications/LibreOffice.app/Contents/MacOS/soffice LIVE_TEMPLATES_DIR=/path/to/template-export node scripts/test-corpus/live-convert.mjs
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const run = promisify(execFile);
const dir = process.env.LIVE_TEMPLATES_DIR;
const soffice = process.env.LIBREOFFICE_PATH || 'soffice';
if (!dir) throw new Error('Set LIVE_TEMPLATES_DIR');
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
const values = JSON.parse(fs.readFileSync(path.join(dir, 'values.json'), 'utf8'));
for (const sub of ['pdf', 'png']) fs.mkdirSync(path.join(dir, sub), { recursive: true });

async function convert(input, to) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-live-'));
  try {
    fs.copyFileSync(input, path.join(tmp, 'input.docx'));
    const started = Date.now();
    await run(soffice, ['--headless', '--norestore', `-env:UserInstallation=file://${tmp}/profile`, '--convert-to', to, '--outdir', tmp, path.join(tmp, 'input.docx')], { timeout: 180_000 });
    return { buf: fs.readFileSync(path.join(tmp, `input.${to.split(':')[0]}`)), ms: Date.now() - started };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
async function pdfInfo(buf) {
  const doc = await getDocument({ data: new Uint8Array(buf), useSystemFonts: true }).promise;
  let text = '';
  for (let i = 1; i <= doc.numPages; i++) text += (await (await doc.getPage(i)).getTextContent()).items.map((x) => x.str).join(' ') + '\n';
  return { pages: doc.numPages, text: text.normalize('NFC').replace(/\s+/g, ' ') };
}

const results = [];
for (const t of manifest) {
  const filledPath = path.join(dir, 'filled', `${t.id}.docx`);
  if (!t.file || !fs.existsSync(filledPath)) {
    results.push({ name: t.name, error: t.error || 'not filled' });
    continue;
  }
  try {
    const original = await pdfInfo((await convert(path.join(dir, t.file), 'pdf')).buf);
    const filled = await convert(filledPath, 'pdf');
    fs.writeFileSync(path.join(dir, 'pdf', `${t.id}.pdf`), filled.buf);
    const info = await pdfInfo(filled.buf);
    const png = await convert(filledPath, 'png');
    fs.writeFileSync(path.join(dir, 'png', `${t.id}.png`), png.buf);
    const missing = Object.entries(values[t.id] || {}).filter(([, v]) => !info.text.includes(v)).map(([k]) => k);
    const leftovers = [...info.text.matchAll(/\{\{\s*([^{}]{1,60}?)\s*\}\}/g)].map((m) => m[1]);
    results.push({ name: t.name, pagesOriginal: original.pages, pagesFilled: info.pages, convertMs: filled.ms, missingInPdf: missing, leftoversInPdf: leftovers });
    console.log(`${missing.length || leftovers.length ? 'CHECK' : 'ok   '} ${t.name}: ${original.pages}→${info.pages} pages, ${filled.ms} ms${missing.length ? `, missing ${missing.join(', ')}` : ''}${leftovers.length ? `, leftover {{${leftovers.join('}}, {{')}}}` : ''}`);
  } catch (error) {
    results.push({ name: t.name, error: String(error?.message || error) });
    console.log(`FAIL  ${t.name}: ${error?.message || error}`);
  }
}
fs.writeFileSync(path.join(dir, 'pdf-report.json'), JSON.stringify(results, null, 2));
