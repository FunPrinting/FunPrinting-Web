import { inflateRawSync } from 'node:zlib';
import PizZip from 'pizzip';

/** Largest XML part we expand. Real documents are a few MB; a 20 MB zip bomb could expand to gigabytes. */
const MAX_XML_PART_BYTES = 30 * 1024 * 1024;

/**
 * Throws if a part would expand beyond MAX_XML_PART_BYTES. PizZip trusts the size in the zip
 * header and inflates without a limit, so the compressed data is test-inflated with a cap first.
 */
export function assertPartSizes(zip: PizZip, paths: string[]): void {
  for (const path of paths) {
    const data = (zip.files[path] as unknown as { _data?: { uncompressedSize?: number; compressionMethod?: string; getCompressedContent?: () => Uint8Array } })._data;
    if (!data || typeof data.getCompressedContent !== 'function') continue; // added in memory, not read from a file
    if ((data.uncompressedSize ?? 0) > MAX_XML_PART_BYTES) throw new DocxFileError('Document is too large to process');
    if (data.compressionMethod === '\x08\x00') {
      try {
        inflateRawSync(data.getCompressedContent(), { maxOutputLength: MAX_XML_PART_BYTES });
      } catch (error) {
        if (error instanceof RangeError || (error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw new DocxFileError('Document is too large to process');
        throw new DocxFileError(DAMAGED_DOCX);
      }
    }
  }
}

/** A file that cannot be used as a .docx template. The message is meant for the user. */
export class DocxFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocxFileError';
  }
}

const CFB_MAGIC = Buffer.from('d0cf11e0a1b11ae1', 'hex');

/**
 * Why a file is not a .docx, in words for the user, or null when it is a zip. Word 97-2003
 * files and password-protected .docx files are both OLE compound files (not zips); the
 * encrypted kind holds an "EncryptedPackage" stream.
 */
export function notDocxReason(buf: Buffer): string | null {
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b) return null;
  if (buf.length >= 8 && buf.subarray(0, 8).equals(CFB_MAGIC)) {
    if (buf.includes(Buffer.from('EncryptedPackage', 'utf16le'))) {
      return 'This Word file is password-protected. Remove the password in Word (File > Info > Protect Document), save it, and upload it again.';
    }
    if (buf.includes(Buffer.from('WordDocument', 'utf16le'))) {
      return 'This is an old Word 97-2003 (.doc) file. Open it in Word, save it as a Word Document (.docx), and upload that file.';
    }
  }
  return 'This file is not a Word document (.docx).';
}

export const DAMAGED_DOCX = 'This .docx file is damaged or incomplete. Open it in Word, save it again, and upload the new file.';

/** Opens a .docx, with a user-facing DocxFileError for anything that is not a readable one. */
export function openDocx(buf: Buffer): PizZip {
  if (!buf || buf.length === 0) throw new DocxFileError('The file is empty.');
  const reason = notDocxReason(buf);
  if (reason) throw new DocxFileError(reason);
  let zip: PizZip;
  try {
    zip = new PizZip(buf);
  } catch {
    throw new DocxFileError(DAMAGED_DOCX);
  }
  if (!zip.file('word/document.xml')) throw new DocxFileError('This file is not a Word document (.docx).');
  return zip;
}

const DOCX_MAIN_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';

/**
 * Word refuses to open a .docx whose main part is declared as a macro document (.docm) or a
 * template (.dotx/.dotm), which is what a renamed file is. Declares it as a document and drops
 * the macros, which a filled customer document should not carry anyway.
 */
export function makePlainDocx(zip: PizZip): void {
  const types = zip.file('[Content_Types].xml')?.asText();
  if (!types) return;
  let next = types.replace(
    /application\/vnd\.(?:ms-word\.document\.macroEnabled|ms-word\.template\.macroEnabledTemplate|openxmlformats-officedocument\.wordprocessingml\.template)\.main\+xml/g,
    DOCX_MAIN_TYPE
  );
  const macroParts = Object.keys(zip.files).filter((f) => /^word\/(?:vbaProject\.bin|vbaData\.xml|_rels\/vbaProject\.bin\.rels)$/.test(f));
  if (macroParts.length) {
    for (const f of macroParts) {
      zip.remove(f);
      next = next.replace(new RegExp(`<Override[^>]*PartName="/${f.replace(/[.]/g, '\\.')}"[^>]*/>`, 'g'), '');
    }
    const relsPath = 'word/_rels/document.xml.rels';
    const rels = zip.file(relsPath)?.asText();
    if (rels) zip.file(relsPath, rels.replace(/<Relationship[^>]*Type="[^"]*\/vbaProject"[^>]*\/>/g, ''));
  }
  if (next !== types) zip.file('[Content_Types].xml', next);
}

/**
 * Sanitize a form value before inserting into DOCX template.
 * Strips XML-unsafe control characters (except newlines/tabs) and trims whitespace.
 */
export function sanitizeFormValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  // Remove characters XML 1.0 forbids: control characters (keep \t \n \r), U+FFFE/U+FFFF
  // and unpaired surrogates. Any of them makes Word refuse the whole document.
  return value
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .trim();
}

/** Sanitize all string values in a form data object. */
function sanitizeFormData(data: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    sanitized[key] = sanitizeFormValue(value);
  }
  return sanitized;
}

/**
 * A `{{placeholder}}` as listed on the template form: a name that starts with a letter in any
 * script (Hindi too) and holds letters, combining marks, digits, spaces, `_ . - ' ’`. Spaces
 * just inside the braces are allowed. Code such as `style={{ color: 'red' }}` or `{{a: 1}}`
 * does not match. Filling accepts any name between `{{ }}` that has a form value.
 */
export const PLACEHOLDER_PATTERN = /\{\{\s*(\p{L}[\p{L}\p{M}\p{N}_\s.'\u2019-]*?)\s*\}\}/u;

/**
 * Normalize placeholder name (collapse spaces to underscores) for flexible matching.
 */
export function normalizePlaceholderName(name: string): string {
  return name.trim().replace(/\s+/g, '_');
}

/** Escape special XML characters in replacement text. */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Convert plain text (including newlines) into valid WordprocessingML inner `<w:t>` content. */
function formatReplacementXml(value: string): string {
  const escaped = escapeXml(value);
  if (!/[\r\n]/.test(escaped)) return escaped;
  return escaped.replace(/\r?\n/g, '</w:t><w:br/><w:t xml:space="preserve">');
}

/** Build a case- and whitespace-normalized lookup map from form data. */
export function buildDataLookup(data: Record<string, unknown>): Map<string, string> {
  const lookup = new Map<string, string>();
  for (const [key, rawValue] of Object.entries(data)) {
    if (rawValue === undefined || rawValue === null) continue;
    const val = String(rawValue);
    const trimmed = key.trim();
    const normalized = normalizePlaceholderName(trimmed);
    lookup.set(trimmed, val);
    lookup.set(trimmed.toLowerCase(), val);
    lookup.set(normalized, val);
    lookup.set(normalized.toLowerCase(), val);
  }
  return lookup;
}

/** A `<w:t>` text node. Not a self-closing `<w:t xml:space="preserve"/>`, which would swallow the following runs. */
const TEXT_NODE = /<w:t(?:\s[^>]*?)?(?<!\/)>([\s\S]*?)<\/w:t>/;

interface TextNodeSpan {
  fullMatchStart: number;
  fullMatchEnd: number;
  openTag: string;
  rawInner: string;
  textStart: number;
  textEnd: number;
}

interface SpanReplacement {
  start: number;
  end: number;
  replacementXml: string;
}

/**
 * Inspect all `<w:t>` nodes inside a single `<w:p>` paragraph, concatenate their text
 * to detect placeholders even when Word splits them across multiple `<w:r>` runs,
 * and apply replacements while preserving the `<w:rPr>` formatting of the first run.
 */
function replaceParagraphRuns(
  pXml: string,
  findReplacements: (paragraphText: string) => SpanReplacement[] | null
): string {
  const tRegex = new RegExp(TEXT_NODE.source, 'g');
  const nodes: TextNodeSpan[] = [];
  let match: RegExpExecArray | null;
  let fullText = '';

  while ((match = tRegex.exec(pXml)) !== null) {
    const rawInner = match[1];
    const textStart = fullText.length;
    fullText += rawInner;
    nodes.push({
      fullMatchStart: match.index,
      fullMatchEnd: match.index + match[0].length,
      openTag: match[0].slice(0, match[0].indexOf('>') + 1),
      rawInner,
      textStart,
      textEnd: fullText.length,
    });
  }

  if (nodes.length === 0) return pXml;

  const replacements = findReplacements(fullText);
  if (!replacements || replacements.length === 0) return pXml;

  const nodeTexts = nodes.map((n) => n.rawInner);

  // Apply right-to-left so character offsets remain valid for earlier spans
  for (let r = replacements.length - 1; r >= 0; r--) {
    const { start, end, replacementXml } = replacements[r];
    let isFirstRun = true;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.textEnd <= start || node.textStart >= end) continue;
      const localStart = Math.max(0, start - node.textStart);
      const localEnd = Math.min(node.rawInner.length, end - node.textStart);
      const current = nodeTexts[i];
      const before = current.slice(0, localStart);
      const after = current.slice(localEnd);
      if (isFirstRun) {
        nodeTexts[i] = before + replacementXml + after;
        isFirstRun = false;
      } else {
        nodeTexts[i] = before + after;
      }
    }
  }

  let output = '';
  let cursor = 0;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    output += pXml.slice(cursor, node.fullMatchStart);
    let openTag = node.openTag;
    const updatedText = nodeTexts[i];
    if ((updatedText.startsWith(' ') || updatedText.endsWith(' ')) && !openTag.includes('xml:space')) {
      openTag = openTag.replace('<w:t', '<w:t xml:space="preserve"');
    }
    output += openTag + updatedText + '</w:t>';
    cursor = node.fullMatchEnd;
  }
  output += pXml.slice(cursor);
  return output;
}

/**
 * The text of a story split at every paragraph start and end tag. A text box is a paragraph
 * nested inside another, so matching whole `<w:p>…</w:p>` stopped at the inner `</w:p>` and
 * skipped the rest of the outer paragraph. Segments never cross a paragraph boundary.
 */
function paragraphSegments(xml: string): string[] {
  return xml.split(/(<w:p(?:\s[^>]*)?>|<\/w:p>)/);
}

/** Collect all WordprocessingML story XML paths (body, headers, footers, notes). */
export function getTargetXmlPaths(zip: PizZip): string[] {
  return Object.keys(zip.files).filter(
    (filePath) =>
      filePath === 'word/document.xml' ||
      /^word\/(header|footer)\d*\.xml$/.test(filePath) ||
      filePath === 'word/footnotes.xml' ||
      filePath === 'word/endnotes.xml'
  );
}

/**
 * A content control bound to data (`<w:dataBinding>`, e.g. Word's cover page Title or Company
 * fields) shows the value in its data part, not its own text: Word and LibreOffice redisplay
 * `{{College}}` from customXml/item1.xml even after the control's text was filled. The data
 * parts are plain XML text, so placeholders in them are replaced directly.
 */
export function fillBoundData(zip: PizZip, lookup: Map<string, string>): void {
  const parts = Object.keys(zip.files).filter((f) => /^customXml\/item\d+\.xml$/.test(f) || /^docProps\/(core|app|custom)\.xml$/.test(f));
  assertPartSizes(zip, parts);
  for (const part of parts) {
    const xml = zip.file(part)?.asText();
    if (!xml || !xml.includes('{{')) continue;
    const next = xml.replace(/\{\{([^{}<>]+)\}\}/g, (whole, rawKey: string) => {
      const key = rawKey.trim();
      const normalized = normalizePlaceholderName(key);
      const value = lookup.get(key) ?? lookup.get(key.toLowerCase()) ?? lookup.get(normalized) ?? lookup.get(normalized.toLowerCase());
      return value === undefined ? whole : escapeXml(value);
    });
    if (next !== xml) zip.file(part, next);
  }
}

/**
 * Fill a DOCX template using the Full Run-Aware XML Pipeline.
 *
 * Coalesces split `<w:r><w:t>` runs per paragraph so fragmented tags like
 * `<w:t>{</w:t><w:t>{Assistant Professor}}</w:t>` are matched cleanly, preserves all
 * Word formatting/borders/images, XML-escapes values, and leaves non-placeholder
 * double-braces (such as React JSX `style={{ ... }}` in lab manuals) untouched.
 */
export async function fillDocxTemplate(docxBuffer: Buffer, data: Record<string, unknown>): Promise<Buffer> {
  const zip = openDocx(docxBuffer);
  const cleanData = sanitizeFormData(data || {});
  const lookup = buildDataLookup(cleanData);

  const targetPaths = getTargetXmlPaths(zip);
  assertPartSizes(zip, targetPaths);
  makePlainDocx(zip);

  for (const xmlPath of targetPaths) {
    const file = zip.file(xmlPath);
    if (!file) continue;
    let xmlContent = file.asText();
    if (!xmlContent.includes('{')) continue;

    // Odd indexes are the paragraph tags themselves
    xmlContent = paragraphSegments(xmlContent).map((pXml, i) => i % 2 === 1 ? pXml :
      replaceParagraphRuns(pXml, (paragraphText) => {
        if (!paragraphText.includes('{{')) return null;
        const replacements: SpanReplacement[] = [];
        const tagRegex = /\{\{([^{}]+)\}\}/g;
        let tagMatch: RegExpExecArray | null;
        while ((tagMatch = tagRegex.exec(paragraphText)) !== null) {
          const rawKey = tagMatch[1].trim();
          const normalizedKey = normalizePlaceholderName(rawKey);
          const value =
            lookup.get(rawKey) ??
            lookup.get(rawKey.toLowerCase()) ??
            lookup.get(normalizedKey) ??
            lookup.get(normalizedKey.toLowerCase());

          if (value !== undefined) {
            replacements.push({
              start: tagMatch.index,
              end: tagMatch.index + tagMatch[0].length,
              replacementXml: formatReplacementXml(value),
            });
          }
        }
        return replacements;
      })
    ).join('');

    zip.file(xmlPath, xmlContent);
  }

  fillBoundData(zip, lookup);
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/**
 * Extract unique `{{placeholder}}` names from a DOCX document across body, headers,
 * and footers, handling placeholders split across `<w:r><w:t>` XML runs.
 */
export async function extractPlaceholders(docxBuffer: Buffer): Promise<string[]> {
  try {
    const zip = openDocx(docxBuffer);
    assertPartSizes(zip, getTargetXmlPaths(zip));

    const found = new Set<string>();
    const placeholderRegex = new RegExp(PLACEHOLDER_PATTERN.source, 'gu');

    for (const xmlPath of getTargetXmlPaths(zip)) {
      const file = zip.file(xmlPath);
      if (!file) continue;
      const xmlContent = file.asText();
      const paragraphs = paragraphSegments(xmlContent).filter((_, i) => i % 2 === 0);
      for (const pXml of paragraphs) {
        const tRegex = new RegExp(TEXT_NODE.source, 'g');
        let paragraphText = '';
        let tMatch: RegExpExecArray | null;
        while ((tMatch = tRegex.exec(pXml)) !== null) {
          paragraphText += tMatch[1];
        }
        if (!paragraphText.includes('{{')) continue;
        let pMatch: RegExpExecArray | null;
        placeholderRegex.lastIndex = 0;
        while ((pMatch = placeholderRegex.exec(paragraphText)) !== null) {
          // "Full Name" typed with a non-breaking or double space is the same field
          const name = pMatch[1].replace(/\s+/g, ' ').trim();
          if (name) found.add(name);
        }
      }
    }

    return Array.from(found);
  } catch (error) {
    if (error instanceof DocxFileError) throw error;
    console.error('Error extracting placeholders:', error);
    throw new Error('Failed to extract placeholders from DOCX');
  }
}

/**
 * Generate form schema from placeholders
 * @param placeholders - Array of placeholder names
 * @returns Object - Form schema for dynamic form generation
 */
export function generateFormSchema(placeholders: string[]): Record<string, any> {
  // No prototype, so a field named "__proto__" is an ordinary key instead of being dropped
  const schema: Record<string, any> = Object.create(null);

  placeholders.forEach((placeholder) => {
    const defaultPlaceholder = `Enter ${placeholder}`;
    schema[placeholder] = {
      type: 'string',
      label: placeholder.charAt(0).toUpperCase() + placeholder.slice(1),
      required: true,
      placeholder: defaultPlaceholder,
      defaultPlaceholder,
    };
  });

  return schema;
}

/**
 * Validate form data against schema
 * @param formData - Form data to validate
 * @param schema - Form schema
 * @returns Object - Validation result
 */
export function validateFormData(formData: Record<string, any>, schema: any[]): { isValid: boolean; errors: string[] } {
  const errors: string[] = [];

  schema.forEach((field) => {
    if (field.required && (!formData[field.key] || String(formData[field.key]).trim() === '')) {
      errors.push(`${field.key} is required`);
    }
  });

  return {
    isValid: errors.length === 0,
    errors,
  };
}
