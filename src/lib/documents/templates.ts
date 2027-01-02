import 'server-only';
import { z } from 'zod';
import connectDB from '@/lib/mongodb';
import DynamicTemplate from '@/models/DynamicTemplate';
import { fetchTrustedFile } from './fileUrls';
import { stateOfVersion } from '@/lib/templateVersions';
import { TEMPLATE_ENGINES, templateFieldsSchema } from '@/lib/templateFields';

export { templateFieldsSchema };
/** 'classic' (Standard) or 'docxtemplater' (Advanced). */
export const engineSchema = z.enum(TEMPLATE_ENGINES as ['classic', 'docxtemplater']);

export const TEMPLATE_MAX_BYTES = 20 * 1024 * 1024;
/** Same cap as a paid template checkout (src/lib/payments/templateCheckout.ts). */
export const FORM_DATA_MAX_BYTES = 50 * 1024;

/** True when filled-in answers are over FORM_DATA_MAX_BYTES (keeps huge values away from the converters). */
export function formDataTooLarge(formData: unknown): boolean {
  try {
    return Buffer.byteLength(JSON.stringify(formData ?? {})) > FORM_DATA_MAX_BYTES;
  } catch {
    return true;
  }
}

export class TemplateError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message);
    this.name = 'TemplateError';
  }
}

/**
 * The template and its Word file, read from the database and our storage, at version
 * `versionN` (a paid purchase's version) or the current one. Returns that version's engine and fields.
 */
export async function loadTemplateDocx(templateId: unknown, versionN?: number | null) {
  if (typeof templateId !== 'string' || !templateId || templateId.length > 100) throw new TemplateError('templateId is required');
  await connectDB();
  const template = await DynamicTemplate.findOne({ id: templateId }).lean<{
    id: string;
    name: string;
    wordUrl?: string;
    engine?: string;
    fields?: unknown;
    formSchema?: unknown;
    placeholders?: unknown;
    currentVersion?: number;
  }>();
  if (!template) throw new TemplateError('Template not found', 404);
  const version = await stateOfVersion(template, versionN);
  if (!version.fileUrl) throw new TemplateError('This template has no Word file', 404);
  const { buffer } = await fetchTrustedFile(version.fileUrl, { maxBytes: TEMPLATE_MAX_BYTES });
  return { template, docx: buffer, engine: version.engine, fields: version.fields, versionN: version.n };
}

/** A placeholder name as typed between {{ }}: a short, non-empty string without braces. */
const placeholderName = z.string().trim().min(1).max(100).regex(/^[^{}]+$/);

/** Field names of a template (what users fill in). Deduplicated, at most 200. */
export const placeholdersSchema = z.array(placeholderName).max(200).transform((list) => Array.from(new Set(list)));

/** One form field shown on the fill page (see src/app/templates/fill/[id]/page.tsx). Unknown keys are dropped. */
export const formSchemaSchema = z
  .array(
    z.object({
      key: placeholderName,
      type: z.string().max(20).optional(),
      label: z.string().max(200).optional(),
      required: z.boolean().optional(),
      placeholder: z.string().max(200).optional(),
      defaultPlaceholder: z.string().max(200).optional(),
    })
  )
  .max(200);

/** Legacy structured content for templates built without an uploaded Word file. */
export const wordContentSchema = z.object({
  paragraphs: z
    .array(
      z.object({
        text: z.string().max(5000),
        style: z.string().max(20).optional(),
        level: z.number().int().min(1).max(6).optional(),
        isPlaceholder: z.boolean().optional(),
      })
    )
    .max(500),
  tables: z
    .array(z.object({ headers: z.array(z.string().max(500)).max(20), rows: z.array(z.array(z.string().max(2000)).max(20)).max(200) }))
    .max(20),
});
