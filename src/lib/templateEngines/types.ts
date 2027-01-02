import { DocxFileError } from '@/lib/docxProcessor';
import type { FillValue, TemplateEngineName, TemplateField } from '@/lib/templateFields';

export type { TemplateEngineName, TemplateField as FormField };

/** Values for filling: text, yes/no, list rows. Photos are put in separately (photos.ts). */
export type FillData = Record<string, FillValue | unknown>;

export interface TemplateEngine {
  name: TemplateEngineName;
  /** The form fields the document asks for (defaults: text fields, lists with columns, yes/no). */
  extract(buffer: Buffer): Promise<TemplateField[]>;
  /** The filled .docx. */
  fill(buffer: Buffer, data: FillData): Promise<Buffer>;
}

/**
 * Tags in the document that don't fit together (an unclosed list, `{{/B}}` closing `{{#A}}`, …).
 * A DocxFileError, so every route that explains bad files to the user explains these too.
 */
export class TemplateSyntaxError extends DocxFileError {
  constructor(readonly problems: string[]) {
    super(`The document's tags need fixing: ${problems.join(' ')}`);
    this.name = 'TemplateSyntaxError';
  }
}
