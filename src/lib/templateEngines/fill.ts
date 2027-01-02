import 'server-only';
import { fetchTrustedFile, isTrustedFileUrl } from '@/lib/documents/fileUrls';
import { MAX_PHOTO_BYTES, validateFieldValues, type TemplateField } from '@/lib/templateFields';
import { getEngine } from './index';
import { checkPhoto, fillPhotos } from './photos';

/** Form data that doesn't fit the template's fields. `problems` are meant for the user. */
export class FieldValidationError extends Error {
  constructor(readonly problems: string[]) {
    super(`Check these details: ${problems.slice(0, 10).join('; ')}${problems.length > 10 ? '; …' : ''}`);
    this.name = 'FieldValidationError';
  }
}

/** Checks form data against the fields (photos must be files in our storage). Throws FieldValidationError. */
export function checkFormData(fields: TemplateField[], formData: unknown) {
  const { data, errors } = validateFieldValues(fields, formData, isTrustedFileUrl);
  if (errors.length) throw new FieldValidationError(errors);
  return data;
}

/**
 * Fills a template's Word file: checks the data against the fields (unless `lenient`, for the
 * creator's sample, which only drops what doesn't fit), fills the tags with the template's
 * engine, then puts in the photos.
 */
export async function fillTemplateDocx(opts: { docx: Buffer; engine: unknown; fields: TemplateField[]; formData: unknown; lenient?: boolean }): Promise<Buffer> {
  const { data, errors } = validateFieldValues(opts.fields, opts.formData, isTrustedFileUrl);
  if (errors.length && !opts.lenient) throw new FieldValidationError(errors);
  const photos: Record<string, Buffer> = {};
  const text: Record<string, unknown> = {};
  for (const f of opts.fields) {
    const v = data[f.name];
    if (f.type === 'photo') {
      if (typeof v === 'string' && v) {
        const { buffer } = await fetchTrustedFile(v, { maxBytes: MAX_PHOTO_BYTES });
        checkPhoto(buffer);
        photos[f.name] = buffer;
      }
    } else if (v !== undefined) {
      text[f.name] = v;
    }
  }
  const filled = await getEngine(opts.engine).fill(opts.docx, text);
  return fillPhotos(filled, photos);
}
