import Docxtemplater from 'docxtemplater';
import InspectModule from 'docxtemplater/js/inspect-module.js';
import type PizZip from 'pizzip';
import {
  assertPartSizes,
  buildDataLookup,
  DocxFileError,
  fillBoundData,
  makePlainDocx,
  openDocx,
  PLACEHOLDER_PATTERN,
  sanitizeFormValue,
} from '@/lib/docxProcessor';
import { MAX_LIST_ROWS, type TemplateField } from '@/lib/templateFields';
import { TemplateSyntaxError, type FillData, type TemplateEngine } from './types';

/**
 * "Advanced": the free MIT docxtemplater core with `{{ }}` delimiters.
 * `{{Name}}` fields (same names as the Standard engine: any script, spaces), lists
 * `{{#Experiments}}…{{/Experiments}}` and yes/no parts `{{#Girls}}…{{/Girls}}` / `{{^Girls}}…{{/Girls}}`.
 * File checks (zip bomb, .doc, encrypted, damaged, .docm/.dotx) are the Standard engine's.
 */

/** A field name as `{{…}}` accepts it, taken from PLACEHOLDER_PATTERN's capture group. */
const NAME = new RegExp(`^${PLACEHOLDER_PATTERN.source.slice(PLACEHOLDER_PATTERN.source.indexOf('('), PLACEHOLDER_PATTERN.source.lastIndexOf(')') + 1)}$`, 'u');

const cleanName = (tag: string) => tag.replace(/\s+/g, ' ').trim();
/** Same matching as the Standard engine: ignores case, spaces and underscores are the same. */
const keyOf = (name: string) => name.trim().replace(/[\s_]+/g, '_').toLowerCase();

const lookups = new WeakMap<object, Map<string, unknown>>();
function lookup(scope: unknown, key: string): unknown {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return undefined;
  let map = lookups.get(scope);
  if (!map) {
    map = new Map();
    for (const [k, v] of Object.entries(scope as Record<string, unknown>)) if (!map.has(keyOf(k))) map.set(keyOf(k), v);
    lookups.set(scope, map);
  }
  return map.get(key);
}

function parser(tag: string) {
  const name = cleanName(tag);
  if (name === '.') return { get: (scope: unknown) => scope };
  // Not a field name (code such as `style={{ color: 'red' }}`): written back unchanged
  if (!NAME.test(name)) return { get: () => `{{${tag}}}` };
  const key = keyOf(name);
  return { get: (scope: unknown) => lookup(scope, key) };
}

interface Err {
  properties?: { id?: string; xtag?: string; explanation?: string; openingtag?: string; closingtag?: string; errors?: Err[] };
}

function describe(e: Err): string {
  const p = e.properties ?? {};
  const tag = (p.xtag ?? '').trim();
  switch (p.id) {
    case 'unclosed_loop':
      return `"{{#${tag}}}" has no closing "{{/${tag}}}".`;
    case 'unopened_loop':
      return `"{{/${tag}}}" closes a part that was never opened with "{{#${tag}}}".`;
    case 'closing_tag_does_not_match_opening_tag':
      return `"{{#${p.openingtag}}}" is closed by "{{/${p.closingtag}}}"; use "{{/${p.openingtag}}}".`;
    case 'unclosed_tag':
      return `"{{${tag.replace(/^\{+/, '')}" has no closing "}}".`;
    case 'unopened_tag':
      return `"${tag.replace(/\}+$/, '')}}}" has no opening "{{".`;
    case 'duplicate_open_tag':
      return `"${tag}" has "{{" twice.`;
    case 'duplicate_close_tag':
      return `"${tag}" has "}}" twice.`;
    case 'unbalanced_loop_tags':
      return `List and yes/no parts overlap (${p.explanation?.replace(/^Unbalanced loop tags /, '')}); close the inner one first.`;
    case 'loop_position_invalid':
      return `The start and end of "${tag}" are in different places (for example one in a table, one outside it).`;
    default:
      return p.explanation ?? 'A tag is not written correctly.';
  }
}

/** Template errors as TemplateSyntaxError; anything else is a damaged file. */
function asUserError(error: unknown): Error {
  if (error instanceof DocxFileError) return error;
  const e = error as Err;
  const list = e?.properties?.errors?.length ? e.properties.errors : e?.properties?.id ? [e] : null;
  if (!list) {
    return new DocxFileError('This .docx file could not be read. Open it in Word, save it again, and upload the new file.');
  }
  if (list.some((x) => x.properties?.id === 'file_has_invalid_xml' || x.properties?.id === 'malformed_xml')) {
    return new DocxFileError('This .docx file is damaged or incomplete. Open it in Word, save it again, and upload the new file.');
  }
  return new TemplateSyntaxError(Array.from(new Set(list.map(describe))));
}

interface Part {
  type: string;
  value: string;
  module?: string;
  inverted?: boolean;
  subparsed?: Part[];
}

/** The free core templates body, headers, footers, footnotes and comments; endnotes are added here. */
const endnotesModule = () => ({
  name: 'EndnotesModule',
  optionsTransformer(options: unknown, doc: { zip: PizZip; targets: string[] }) {
    if (doc.zip.file('word/endnotes.xml')) doc.targets.push('word/endnotes.xml');
    return options;
  },
});

function prepare(buffer: Buffer): { zip: PizZip; doc: Docxtemplater; inspect: InspectModule } {
  const zip = openDocx(buffer);
  assertPartSizes(zip, Object.keys(zip.files).filter((f) => /\.(xml|rels)$/.test(f)));
  makePlainDocx(zip);
  const inspect = new InspectModule();
  let doc: Docxtemplater;
  try {
    doc = new Docxtemplater(zip, {
      delimiters: { start: '{{', end: '}}' },
      paragraphLoop: true,
      linebreaks: true,
      parser,
      nullGetter: () => '',
      errorLogging: false,
      modules: [inspect, endnotesModule() as never],
    });
  } catch (error) {
    throw asUserError(error);
  }
  const raw = (inspect.getAllStructuredTags() as unknown as Part[]).filter(function walk(p: Part): boolean {
    return p.module === 'rawxml' || (p.subparsed ?? []).some(walk);
  });
  // `{{@name}}` puts the value in as raw Word XML: not something customers' text may do
  if (raw.length) throw new TemplateSyntaxError([`"{{@${cleanName(raw[0].value)}}}" is not supported; remove the @.`]);
  return { zip, doc, inspect };
}

/** Names used as `{{^Name}}` anywhere: those parts are yes/no, even when they hold fields. */
function invertedNames(parts: Part[], out = new Set<string>()): Set<string> {
  for (const p of parts) {
    if (p.module === 'loop' && p.inverted) out.add(keyOf(cleanName(p.value)));
    invertedNames(p.subparsed ?? [], out);
  }
  return out;
}

/**
 * Fields from docxtemplater's parsed tags: `{{Name}}` text; `{{#Name}}…{{/Name}}` holding fields
 * a list with those columns; without fields, or also used as `{{^Name}}`, a yes/no part.
 */
function toFields(parts: Part[], inverted: Set<string>): TemplateField[] {
  const out = new Map<string, TemplateField>();
  for (const p of parts) {
    if (p.type !== 'placeholder') continue;
    const name = cleanName(p.value);
    if (!NAME.test(name)) continue;
    const k = keyOf(name);
    const existing = out.get(k);
    if (p.module === 'loop') {
      const sub = toFields(p.subparsed ?? [], inverted);
      if (sub.length && !inverted.has(k)) {
        const list: TemplateField = existing?.type === 'list' ? existing : { name: existing?.name ?? name, label: existing?.name ?? name, type: 'list', required: true, fields: [] };
        for (const f of sub) if (!list.fields!.some((x) => keyOf(x.name) === keyOf(f.name))) list.fields!.push(f);
        out.set(k, list);
      } else if (!existing) {
        out.set(k, { name, label: name, type: 'yesno', required: false });
      } else if (existing.type !== 'list') {
        existing.type = 'yesno';
        existing.required = false;
      }
      // Fields inside a yes/no part are ordinary fields of the same form
      if (out.get(k)?.type === 'yesno') for (const f of sub) if (!out.has(keyOf(f.name))) out.set(keyOf(f.name), f);
    } else if (!existing) {
      out.set(k, { name, label: name, type: 'text', required: true });
    }
  }
  return [...out.values()];
}

/** A list column that names a form field (e.g. `{{College}}` inside the list) is that field, not a column. */
function dropOuterNames(fields: TemplateField[], outer = new Set<string>()): TemplateField[] {
  const names = new Set([...outer, ...fields.map((f) => keyOf(f.name))]);
  return fields.map((f) => (f.type === 'list' ? { ...f, fields: dropOuterNames((f.fields ?? []).filter((s) => !names.has(keyOf(s.name))), names) } : f));
}

function sanitize(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return sanitizeFormValue(value);
  if (Array.isArray(value)) return depth > 3 ? [] : value.slice(0, MAX_LIST_ROWS).map((v) => sanitize(v, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitize(v, depth + 1)]));
  return value;
}

export const docxtemplaterEngine: TemplateEngine = {
  name: 'docxtemplater',
  async extract(buffer) {
    const { inspect } = prepare(buffer);
    const parts = inspect.getAllStructuredTags() as unknown as Part[];
    return dropOuterNames(toFields(parts, invertedNames(parts)));
  },
  async fill(buffer, data: FillData) {
    const { zip, doc } = prepare(buffer);
    const clean = sanitize(data ?? {}) as Record<string, unknown>;
    try {
      doc.render(clean);
    } catch (error) {
      throw asUserError(error);
    }
    const out = doc.getZip() as PizZip;
    // Cover-page fields bound to customXml/docProps, as the Standard engine does
    fillBoundData(out, buildDataLookup(Object.fromEntries(Object.entries(clean).filter(([, v]) => typeof v === 'string'))));
    return out.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
  },
};

/** Tags only the Advanced engine understands: `{{#…}}`, `{{/…}}`, `{{^…}}`. */
export const ADVANCED_TAG = /\{\{\s*[#/^]/;
