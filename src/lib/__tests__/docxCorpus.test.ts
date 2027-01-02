import { describe, expect, it } from 'vitest';
import { extractPlaceholders, fillDocxTemplate } from '@/lib/docxProcessor';
import { corpusCases } from '../../../scripts/test-corpus/cases';
import { checkFilled } from '../../../scripts/test-corpus/checks';

/**
 * Realistic .docx templates (scripts/test-corpus/cases.ts) through extractPlaceholders and
 * fillDocxTemplate. Built in memory; LibreOffice/textutil-made files are checked by
 * scripts/test-corpus/make-docx-corpus.ts and the PDF output by convert-check.mjs.
 */
describe('docx template corpus', () => {
  for (const c of corpusCases) {
    it(`${c.id}: ${c.title}`, async () => {
      const input = await c.build();
      if (c.error) {
        await expect(fillDocxTemplate(input, c.data)).rejects.toThrow(c.error);
        await expect(extractPlaceholders(input)).rejects.toThrow(c.error);
        return;
      }
      const found = await extractPlaceholders(input);
      expect(new Set(found).size).toBe(found.length);
      expect([...found].sort()).toEqual([...(c.placeholders ?? [])].sort());
      const started = Date.now();
      const output = await fillDocxTemplate(input, c.data);
      expect(Date.now() - started).toBeLessThan(5000);
      expect(await checkFilled(c, input, output)).toEqual([]);
    }, 30_000);
  }
});
