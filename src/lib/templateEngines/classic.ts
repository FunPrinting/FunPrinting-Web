import { extractPlaceholders, fillDocxTemplate } from '@/lib/docxProcessor';
import { textField } from '@/lib/templateFields';
import type { FillData, TemplateEngine } from './types';

/** Yes/no answers read as words in a fields-only document; lists can't be placed, so they are dropped. */
function flatten(data: FillData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data ?? {})) {
    if (typeof v === 'boolean') out[k] = v ? 'Yes' : 'No';
    else if (!Array.isArray(v)) out[k] = v;
  }
  return out;
}

/** "Standard": `{{Name}}` fields only, the original pipeline in src/lib/docxProcessor.ts. */
export const classicEngine: TemplateEngine = {
  name: 'classic',
  async extract(buffer) {
    return (await extractPlaceholders(buffer)).map(textField);
  },
  async fill(buffer, data) {
    return fillDocxTemplate(buffer, flatten(data));
  },
};
