import 'server-only';
import connectDB from '@/lib/mongodb';
import DynamicTemplate from '@/models/DynamicTemplate';
import { fetchTrustedFile } from './fileUrls';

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

/** The template and its Word file, read from the database and our storage. */
export async function loadTemplateDocx(templateId: unknown) {
  if (typeof templateId !== 'string' || !templateId || templateId.length > 100) throw new TemplateError('templateId is required');
  await connectDB();
  const template = await DynamicTemplate.findOne({ id: templateId }).lean<{ id: string; name: string; wordUrl?: string }>();
  if (!template) throw new TemplateError('Template not found', 404);
  if (!template.wordUrl) throw new TemplateError('This template has no Word file', 404);
  const { buffer } = await fetchTrustedFile(template.wordUrl, { maxBytes: TEMPLATE_MAX_BYTES });
  return { template, docx: buffer };
}
