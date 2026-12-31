/**
 * Checks the real templates exported from the live site (scripts/test-corpus/export-live-templates.mjs).
 * Skipped unless LIVE_TEMPLATES_DIR points at the export folder:
 *
 *   LIVE_TEMPLATES_DIR=/path/to/template-export npx vitest run src/lib/__tests__/liveTemplates.test.ts
 *
 * For every template: the fields found now vs the ones saved on the template, filling with
 * realistic student data, XML validity, and no {{field}} left behind. Filled files go to
 * <dir>/filled/ for scripts/test-corpus/live-convert.mjs (LibreOffice PDF check).
 */
import fs from 'node:fs';
import path from 'node:path';
import PizZip from 'pizzip';
import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { extractPlaceholders, fillDocxTemplate } from '@/lib/docxProcessor';
import { storyText } from '../../../scripts/test-corpus/checks';

const dir = process.env.LIVE_TEMPLATES_DIR;
type Entry = { id: string; name: string; isPublic: boolean; isPaid: boolean; placeholders: string[]; file: string | null; error: string | null };

/** Realistic values by field name. */
function sampleValue(name: string): string {
  const n = name.toLowerCase().replace(/[^a-z]/g, '');
  if (/father/.test(n)) return 'Rajesh Kumar Sharma';
  if (/mother/.test(n)) return 'Sunita Sharma';
  if (/assistant|professor|teacher|faculty|submittedto|guide|mentor/.test(n)) return 'Dr. Meenakshi Verma';
  if (/teachingassistant|ta$/.test(n)) return 'Mr. Arjun Mehta';
  if (/enrol/.test(n)) return 'A12405222034';
  if (/roll/.test(n)) return '2211075';
  if (/sec|section/.test(n)) return 'B';
  if (/branch|dept|department|course/.test(n)) return 'Computer Science and Engineering';
  if (/sem/.test(n)) return '5';
  if (/year|batch/.test(n)) return '2022-2026';
  if (/college|university|institute/.test(n)) return 'Graphic Era Hill University, Haldwani';
  if (/date/.test(n)) return '15-01-2027';
  if (/subject/.test(n)) return 'Database Management Systems';
  if (/name/.test(n)) return 'Aditi Singh Rawat';
  return `Sample ${name}`;
}

const parseErrors = (xml: string): string[] => {
  const errors: string[] = [];
  new DOMParser({ errorHandler: { warning: () => undefined, error: (m: string) => void errors.push(m), fatalError: (m: string) => void errors.push(m) } }).parseFromString(xml, 'text/xml');
  return errors;
};

describe.skipIf(!dir)('live templates', () => {
  const manifest: Entry[] = dir ? JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) : [];
  const report: Array<Record<string, unknown>> = [];
  if (dir) fs.mkdirSync(path.join(dir, 'filled'), { recursive: true });

  for (const t of manifest) {
    it(`${t.name} (${t.id})`, async () => {
      expect(t.error, `download failed: ${t.error}`).toBeNull();
      const input = fs.readFileSync(path.join(dir!, t.file!));
      const found = await extractPlaceholders(input);
      const saved = t.placeholders;
      const lower = (a: string[]) => new Set(a.map((s) => s.toLowerCase()));
      const missingFromForm = found.filter((p) => !lower(saved).has(p.toLowerCase()));
      const notInFile = saved.filter((p) => !lower(found).has(p.toLowerCase()));
      const values = Object.fromEntries([...new Set([...saved, ...found])].map((p) => [p, sampleValue(p)]));
      const started = Date.now();
      const filled = await fillDocxTemplate(input, values);
      const fillMs = Date.now() - started;
      fs.writeFileSync(path.join(dir!, 'filled', `${t.id}.docx`), filled);

      const zip = new PizZip(filled);
      const xmlErrors = Object.keys(zip.files)
        .filter((f) => f.endsWith('.xml') || f.endsWith('.rels'))
        .flatMap((f) => parseErrors(zip.file(f)!.asText()).map((e) => `${f}: ${e}`));
      const text = storyText(filled);
      const leftovers = [...text.matchAll(/\{\{\s*([^{}]{1,80}?)\s*\}\}/g)].map((m) => m[1]).filter((p) => lower(Object.keys(values)).has(p.toLowerCase()));
      const valuesMissing = Object.entries(values).filter(([, v]) => !text.includes(v)).map(([k]) => k);

      report.push({ id: t.id, name: t.name, kb: Math.round(input.length / 1024), saved, found, missingFromForm, notInFile, fillMs, xmlErrors: xmlErrors.length, leftovers, valuesMissing });
      fs.writeFileSync(path.join(dir!, 'report.json'), JSON.stringify(report, null, 2));
      fs.writeFileSync(path.join(dir!, 'values.json'), JSON.stringify(Object.fromEntries(manifest.map((m) => [m.id, Object.fromEntries([...new Set(m.placeholders)].map((p) => [p, sampleValue(p)]))])), null, 2));

      expect(xmlErrors).toEqual([]);
      expect(leftovers).toEqual([]);
      expect(valuesMissing).toEqual([]);
    }, 60_000);
  }
});
