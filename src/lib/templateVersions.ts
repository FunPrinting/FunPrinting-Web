import 'server-only';
import TemplateVersion from '@/models/TemplateVersion';
import { fieldsOf, type TemplateEngineName, type TemplateField } from '@/lib/templateFields';

/** What a version fixes: the file, the engine and the fields. */
export interface TemplateState {
  fileUrl: string;
  engine: TemplateEngineName;
  fields: TemplateField[];
}

interface TemplateLike {
  id: string;
  wordUrl?: string;
  engine?: string;
  fields?: unknown;
  formSchema?: unknown;
  placeholders?: unknown;
  currentVersion?: number;
}

/** The template's current state (older templates: classic, fields from formSchema/placeholders). */
export function currentState(t: TemplateLike): TemplateState {
  return { fileUrl: t.wordUrl ?? '', engine: t.engine === 'docxtemplater' ? 'docxtemplater' : 'classic', fields: fieldsOf(t) };
}

function isDuplicate(e: unknown) {
  return (e as { code?: number })?.code === 11000;
}

/** Version 1, when a template is created. */
export async function recordFirstVersion(t: TemplateLike): Promise<void> {
  const s = currentState(t);
  if (!s.fileUrl) return;
  await TemplateVersion.create({ templateId: t.id, n: 1, ...s }).catch((e) => {
    if (!isDuplicate(e)) throw e;
  });
}

/**
 * Records the next version after the file, engine or fields changed. `before` is the state
 * being replaced: a template from before versions has no stored version, so it is saved first
 * as its current number, and purchases made before the change keep getting it.
 * Sets `t.currentVersion`; the caller saves the template.
 */
export async function recordNextVersion(t: TemplateLike, before: TemplateState): Promise<number> {
  const cur = t.currentVersion ?? 1;
  if (before.fileUrl && !(await TemplateVersion.exists({ templateId: t.id, n: cur }))) {
    await TemplateVersion.create({ templateId: t.id, n: cur, ...before }).catch((e) => {
      if (!isDuplicate(e)) throw e;
    });
  }
  const last = await TemplateVersion.findOne({ templateId: t.id }).sort({ n: -1 }).select('n').lean<{ n: number } | null>();
  const n = Math.max(cur, last?.n ?? 0) + 1;
  await TemplateVersion.create({ templateId: t.id, n, ...currentState(t) });
  t.currentVersion = n;
  return n;
}

/** The state of version `n` (the current one when `n` is missing, current, or was never stored). */
export async function stateOfVersion(t: TemplateLike, n?: number | null): Promise<TemplateState & { n: number }> {
  const cur = t.currentVersion ?? 1;
  if (n && n !== cur) {
    const v = await TemplateVersion.findOne({ templateId: t.id, n }).lean<{ fileUrl: string; engine?: string; fields?: TemplateField[] } | null>();
    if (v) return { n, fileUrl: v.fileUrl, engine: v.engine === 'docxtemplater' ? 'docxtemplater' : 'classic', fields: v.fields ?? [] };
  }
  return { n: cur, ...currentState(t) };
}

/** Version history for the edit page, newest first. */
export async function listVersions(t: TemplateLike): Promise<Array<{ n: number; engine: TemplateEngineName; createdAt: Date | null }>> {
  const rows = await TemplateVersion.find({ templateId: t.id }).sort({ n: -1 }).select('n engine createdAt').lean<Array<{ n: number; engine?: string; createdAt?: Date }>>();
  if (!rows.length) return [{ n: t.currentVersion ?? 1, engine: currentState(t).engine, createdAt: null }];
  return rows.map((r) => ({ n: r.n, engine: r.engine === 'docxtemplater' ? 'docxtemplater' : 'classic', createdAt: r.createdAt ?? null }));
}

export async function deleteVersions(templateId: string): Promise<void> {
  await TemplateVersion.deleteMany({ templateId });
}
