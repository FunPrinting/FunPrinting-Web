/**
 * Form fields of a template (DynamicTemplate.fields) and the checks on what customers fill in.
 * Shared by the server routes and the create/edit/fill pages, so it has no server-only imports.
 */
import { z } from 'zod';

export const FIELD_TYPES = ['text', 'longtext', 'date', 'number', 'dropdown', 'yesno', 'list', 'photo'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  text: 'Short text',
  longtext: 'Long text',
  date: 'Date',
  number: 'Number',
  dropdown: 'Dropdown',
  yesno: 'Yes / no',
  list: 'List (repeating rows)',
  photo: 'Photo',
};

export interface TemplateField {
  name: string;
  label: string;
  type: FieldType;
  required: boolean;
  help?: string;
  /** Regular expression the whole value must match (text, longtext, number). */
  pattern?: string;
  /** Choices of a dropdown. */
  options?: string[];
  /** Columns of each row of a list. */
  fields?: TemplateField[];
}

export type TemplateEngineName = 'classic' | 'docxtemplater';
export const TEMPLATE_ENGINES: readonly TemplateEngineName[] = ['classic', 'docxtemplater'];

/** Rows a list field accepts. */
export const MAX_LIST_ROWS = 50;
/** Largest photo a customer can upload. */
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

const fieldName = z.string().trim().min(1).max(100).regex(/^[^{}]+$/);

function validPattern(p: string): boolean {
  try {
    new RegExp(p, 'u');
    return true;
  } catch {
    return false;
  }
}

const baseField = z.object({
  name: fieldName,
  label: z.string().trim().max(200).optional(),
  type: z.enum(FIELD_TYPES).default('text'),
  required: z.boolean().default(true),
  help: z.string().trim().max(300).optional(),
  pattern: z.string().max(200).refine(validPattern, 'The pattern is not a valid regular expression').optional(),
  options: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
});

type FieldInput = z.input<typeof baseField> & { fields?: FieldInput[] };

/** Fields as sent by the create/edit pages. Lists hold at most 2 levels of sub-lists. */
export const templateFieldsSchema: z.ZodType<TemplateField[], FieldInput[]> = z.lazy(() =>
  z
    .array(baseField.extend({ fields: templateFieldsSchema.optional() }))
    .max(200)
    .superRefine((list, ctx) => {
      const seen = new Set<string>();
      list.forEach((f, i) => {
        const k = f.name.toLowerCase();
        if (seen.has(k)) ctx.addIssue({ code: 'custom', path: [i, 'name'], message: `"${f.name}" is listed twice` });
        seen.add(k);
        if (f.type === 'dropdown' && !f.options?.length) ctx.addIssue({ code: 'custom', path: [i, 'options'], message: `Give "${f.name}" at least one choice` });
      });
    })
    .transform((list) =>
      list.map((f) => {
        const out: TemplateField = { name: f.name, label: f.label || f.name, type: f.type, required: f.required };
        if (f.help) out.help = f.help;
        if (f.pattern && ['text', 'longtext', 'number'].includes(f.type)) out.pattern = f.pattern;
        if (f.type === 'dropdown' && f.options?.length) out.options = Array.from(new Set(f.options));
        if (f.type === 'list') out.fields = (f.fields as TemplateField[] | undefined) ?? [];
        return out;
      })
    )
) as never;

/** A plain text field, the default for a `{{name}}` found in the document. */
export function textField(name: string): TemplateField {
  return { name, label: name, type: 'text', required: true };
}

/**
 * The fields of a template. Templates saved before `fields` existed have a formSchema
 * (`{ key, label, type, required }`) or only placeholder names.
 */
export function fieldsOf(t: { fields?: unknown; formSchema?: unknown; placeholders?: unknown }): TemplateField[] {
  if (Array.isArray(t.fields) && t.fields.length) return t.fields as TemplateField[];
  if (Array.isArray(t.formSchema) && t.formSchema.length) {
    return (t.formSchema as Array<{ key?: string; label?: string; type?: string; required?: boolean }>)
      .filter((f) => f && typeof f.key === 'string' && f.key)
      .map((f) => ({
        name: f.key!,
        label: f.label || f.key!,
        type: f.type === 'textarea' ? 'longtext' : f.type === 'date' || f.type === 'number' ? f.type : 'text',
        required: f.required !== false,
      }));
  }
  return Array.isArray(t.placeholders) ? (t.placeholders as unknown[]).filter((p): p is string => typeof p === 'string').map(textField) : [];
}

/** The legacy formSchema for code that still reads it (my-templates, the mobile app). */
export function formSchemaOf(fields: TemplateField[]) {
  return fields.map((f) => ({
    key: f.name,
    type: f.type === 'longtext' ? 'textarea' : f.type === 'date' || f.type === 'number' ? f.type : 'string',
    label: f.label,
    required: f.required,
    placeholder: `Enter ${f.name}`,
    defaultPlaceholder: `Enter ${f.name}`,
  }));
}

/**
 * Fields for a new or re-read file: what the file holds, keeping the creator's edits
 * (label, required, help, …) of fields with the same name and kind.
 */
export function mergeFields(found: TemplateField[], previous: TemplateField[]): TemplateField[] {
  const byName = new Map(previous.map((f) => [f.name.toLowerCase(), f]));
  return found.map((f) => {
    const old = byName.get(f.name.toLowerCase());
    if (!old) return f;
    // A list or photo must stay what the file says; text kinds can be refined by the creator
    const structural = (t: FieldType) => t === 'list' || t === 'photo' || t === 'yesno';
    if (structural(f.type) || structural(old.type)) {
      if (old.type !== f.type) return f;
      const merged: TemplateField = { ...old, name: f.name };
      if (f.type === 'list') merged.fields = mergeFields(f.fields ?? [], old.fields ?? []);
      return merged;
    }
    return { ...old, name: f.name };
  });
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** What filling uses: strings, booleans for yes/no, arrays of rows for lists, URLs for photos. */
export type FillValue = string | boolean | Array<Record<string, FillValue>>;

function asText(v: unknown): string | null {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

function asYesNo(v: unknown): boolean | null {
  if (v === undefined || v === null || v === '') return false;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string' && /^(true|yes|1)$/i.test(v)) return true;
  if (typeof v === 'string' && /^(false|no|0)$/i.test(v)) return false;
  return null;
}

/**
 * Checks form data against the fields: types, required, pattern, dropdown choices, lists of
 * at most MAX_LIST_ROWS rows of plain values, photos as URLs (`isPhotoUrl` decides which are ours).
 * Returns the cleaned data (only known fields, in the types filling expects) or the problems.
 * Keys are matched ignoring case, as filling does.
 */
export function validateFieldValues(
  fields: TemplateField[],
  input: unknown,
  isPhotoUrl: (url: string) => boolean,
  path = ''
): { data: Record<string, FillValue>; errors: string[] } {
  const errors: string[] = [];
  const data: Record<string, FillValue> = {};
  const src = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const lower = new Map(Object.keys(src).map((k) => [k.trim().toLowerCase(), k]));
  for (const f of fields) {
    const key = lower.get(f.name.toLowerCase());
    const raw = key === undefined ? undefined : src[key];
    const label = `${path}${f.label || f.name}`;
    if (f.type === 'yesno') {
      const b = asYesNo(raw);
      if (b === null) errors.push(`${label}: choose yes or no`);
      else data[f.name] = b;
      continue;
    }
    if (f.type === 'list') {
      const rows = raw === undefined || raw === null || raw === '' ? [] : raw;
      if (!Array.isArray(rows)) {
        errors.push(`${label}: expected a list of rows`);
        continue;
      }
      if (rows.length > MAX_LIST_ROWS) errors.push(`${label}: at most ${MAX_LIST_ROWS} rows`);
      if (f.required && rows.length === 0) errors.push(`${label}: add at least one row`);
      const out: Array<Record<string, FillValue>> = [];
      rows.slice(0, MAX_LIST_ROWS).forEach((row, i) => {
        if (!row || typeof row !== 'object' || Array.isArray(row)) {
          errors.push(`${label} row ${i + 1}: expected the row's values`);
          return;
        }
        const sub = validateFieldValues((f.fields ?? []).filter((s) => s.type !== 'photo'), row, isPhotoUrl, `${label} row ${i + 1}: `);
        errors.push(...sub.errors);
        out.push(sub.data);
      });
      data[f.name] = out;
      continue;
    }
    const text = asText(raw);
    if (text === null) {
      errors.push(`${label}: expected text`);
      continue;
    }
    const value = text.trim();
    if (!value) {
      if (f.required) errors.push(`${label} is required`);
      data[f.name] = '';
      continue;
    }
    if (f.type === 'photo') {
      if (!isPhotoUrl(value)) errors.push(`${label}: upload the photo again`);
      else data[f.name] = value;
      continue;
    }
    if (f.type === 'number' && !/^-?\d+(?:\.\d+)?$/.test(value)) errors.push(`${label}: enter a number`);
    if (f.type === 'date' && (!ISO_DATE.test(value) || Number.isNaN(Date.parse(value)))) errors.push(`${label}: enter a date`);
    if (f.type === 'dropdown' && !(f.options ?? []).includes(value)) errors.push(`${label}: choose one of the options`);
    if (f.pattern && validPattern(f.pattern) && !new RegExp(`^(?:${f.pattern})$`, 'u').test(value)) errors.push(`${label} is not in the expected format`);
    data[f.name] = f.type === 'date' ? formatDate(value) : value;
  }
  return { data, errors };
}

/** 2025-03-09 → 09/03/2025 (the way dates are written in India). */
function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}
