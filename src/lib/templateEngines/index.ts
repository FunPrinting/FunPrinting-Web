import { assertPartSizes, getTargetXmlPaths, openDocx } from '@/lib/docxProcessor';
import { TEMPLATE_ENGINES, type TemplateEngineName } from '@/lib/templateFields';
import { classicEngine } from './classic';
import { ADVANCED_TAG, docxtemplaterEngine } from './docxtemplater';
import { extractPhotoFields } from './photos';
import type { TemplateField } from '@/lib/templateFields';
import type { TemplateEngine } from './types';

export { TemplateSyntaxError } from './types';
export type { FillData, FormField, TemplateEngine } from './types';

/**
 * Template engines: "classic" (Standard, `{{Name}}` fields) and "docxtemplater" (Advanced,
 * lists and yes/no parts). A template stores its engine; older templates are classic.
 */
export function getEngine(name: unknown): TemplateEngine {
  return name === 'docxtemplater' ? docxtemplaterEngine : classicEngine;
}

export function isEngineName(name: unknown): name is TemplateEngineName {
  return typeof name === 'string' && (TEMPLATE_ENGINES as readonly string[]).includes(name);
}

/** The engine a file suggests: Advanced when it has `{{#…}}`, `{{/…}}` or `{{^…}}` tags. Throws DocxFileError for unusable files. */
export function detectEngine(buffer: Buffer): TemplateEngineName {
  const zip = openDocx(buffer);
  const parts = getTargetXmlPaths(zip);
  assertPartSizes(zip, parts);
  for (const part of parts) {
    const xml = zip.file(part)?.asText() ?? '';
    // Text only: a tag split over runs (`{{` bold, `#` plain) is found too
    if (xml.includes('{') && ADVANCED_TAG.test(xml.replace(/<[^>]+>/g, ''))) return 'docxtemplater';
  }
  return 'classic';
}

/** Every field of a document for an engine: its tags, then photo placeholders (pictures with alt text `{{Photo}}`). */
export async function extractFields(engineName: unknown, buffer: Buffer): Promise<TemplateField[]> {
  const fields = await getEngine(engineName).extract(buffer);
  const names = new Set(fields.map((f) => f.name.toLowerCase()));
  for (const p of extractPhotoFields(buffer)) if (!names.has(p.name.toLowerCase())) fields.push(p);
  return fields;
}
