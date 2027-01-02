import { describe, expect, it } from 'vitest';
import { extractPlaceholders, fillDocxTemplate } from '@/lib/docxProcessor';
import { getEngine, TemplateSyntaxError } from '@/lib/templateEngines';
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

/**
 * The same corpus through both engines (src/lib/templateEngines). Differences from Standard are
 * listed here and in docs/reviews/TEMPLATES_DOCX_CORPUS.md ("Advanced" column).
 */
const ADVANCED_REFUSES: Record<string, RegExp> = {
  // Stray braces (`{{Name` unclosed, `{{{{x}}}}`, `}}}` in code) are template errors for docxtemplater
  'c10b-malformed-and-code': /has no closing "\}\}"/,
};
for (const engineName of ['classic', 'docxtemplater'] as const) {
  describe(`docx template corpus, ${engineName} engine`, () => {
    const engine = getEngine(engineName);
    for (const c of corpusCases) {
      it(`${c.id}`, async () => {
        const input = await c.build();
        if (c.error) {
          await expect(engine.fill(input, c.data)).rejects.toThrow(c.error);
          await expect(engine.extract(input)).rejects.toThrow(c.error);
          return;
        }
        const refused = engineName === 'docxtemplater' ? ADVANCED_REFUSES[c.id] : undefined;
        if (refused) {
          const err = await engine.extract(input).catch((e) => e);
          expect(err).toBeInstanceOf(TemplateSyntaxError);
          expect(err.message).toMatch(refused);
          await expect(engine.fill(input, c.data)).rejects.toBeInstanceOf(TemplateSyntaxError);
          return;
        }
        const fields = await engine.extract(input);
        expect(fields.every((f) => f.type === 'text')).toBe(true);
        expect(fields.map((f) => f.name).sort()).toEqual([...(c.placeholders ?? [])].sort());
        const started = Date.now();
        const output = await engine.fill(input, c.data);
        expect(Date.now() - started).toBeLessThan(5000);
        expect(await checkFilled(c, input, output)).toEqual([]);
      }, 30_000);
    }
  });
}
