/** Checks a filled template against its corpus case. Used by the vitest suite and the corpus scripts. */
import PizZip from 'pizzip';
import { DOMParser } from '@xmldom/xmldom';
import * as mammoth from 'mammoth';
import type { CorpusCase } from './cases';

/** Text of every story part (body, headers, footers, notes), paragraphs on separate lines. */
export function storyText(docx: Buffer, partPattern = /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/): string {
  const zip = new PizZip(docx);
  const parts = Object.keys(zip.files).filter((f) => partPattern.test(f));
  const out: string[] = [];
  for (const part of parts) {
    const doc = new DOMParser().parseFromString(zip.file(part)!.asText(), 'text/xml');
    const paras = doc.getElementsByTagName('w:p');
    for (let i = 0; i < paras.length; i++) {
      let line = '';
      const walk = (n: Node) => {
        for (let c = n.firstChild; c; c = c.nextSibling) {
          const name = (c as Element).nodeName;
          if (name === 'w:p') continue; // nested paragraph (text box) is its own line
          if (name === 'w:t') line += c.textContent ?? '';
          else if (name === 'w:br' || name === 'w:cr') line += '\n';
          else if (name === 'w:tab') line += '\t';
          else walk(c);
        }
      };
      walk(paras[i]);
      out.push(line);
    }
  }
  return out.join('\n');
}

/** Problems with a filled document: invalid zip/XML, missing values, leftover placeholders. */
export async function checkFilled(c: CorpusCase, input: Buffer, output: Buffer): Promise<string[]> {
  const problems: string[] = [];
  let zip: PizZip;
  try {
    zip = new PizZip(output);
  } catch (e) {
    return [`output is not a zip: ${(e as Error).message}`];
  }
  for (const name of Object.keys(zip.files)) {
    if (zip.files[name].dir || !/\.(xml|rels)$/.test(name)) continue;
    const errors: string[] = [];
    new DOMParser({ errorHandler: { warning: () => undefined, error: (m: string) => errors.push(m), fatalError: (m: string) => errors.push(m) } }).parseFromString(zip.file(name)!.asText(), 'text/xml');
    if (errors.length) problems.push(`${name} does not parse: ${errors[0]}`);
  }
  // Word refuses a .docx whose main part is declared as a macro document or a template
  const types = zip.file('[Content_Types].xml')?.asText() ?? '';
  if (!/PartName="\/word\/document\.xml"[^>]*ContentType="application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document\.main\+xml"|ContentType="application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document\.main\+xml"[^>]*PartName="\/word\/document\.xml"/.test(types)) {
    problems.push('main part is not declared as a .docx document in [Content_Types].xml');
  }
  if (Object.keys(zip.files).some((f) => /vbaProject|vbaData/.test(f))) problems.push('macros (vbaProject) left in the .docx');
  // Every part of the template is still there (images, styles, rels)
  const before = Object.keys(new PizZip(input).files).filter((f) => !f.endsWith('/'));
  for (const f of before) if (!zip.file(f) && !/vbaProject|vbaData/.test(f)) problems.push(`part lost: ${f}`);

  // Bound content controls display the value from their data part
  for (const f of Object.keys(zip.files).filter((n) => /^customXml\/item\d+\.xml$/.test(n))) {
    for (const key of c.placeholders ?? []) if (key in c.data && zip.file(f)!.asText().includes(`{{${key}}}`)) problems.push(`bound data ${f} still holds {{${key}}}`);
  }
  const text = storyText(output);
  const flat = text.replace(/\n/g, ' ');
  for (const s of c.expect ?? []) if (!text.includes(s) && !flat.includes(s)) problems.push(`missing text: ${JSON.stringify(s.slice(0, 80))}`);
  for (const s of c.keep ?? []) if (!text.includes(s)) problems.push(`template text changed: ${JSON.stringify(s)}`);
  for (const s of c.forbid ?? []) if (text.includes(s)) problems.push(`leftover text: ${JSON.stringify(s)}`);
  for (const key of Object.keys(c.data)) {
    if ((c.placeholders ?? []).includes(key) && text.includes(`{{${key}}}`) && !Object.values(c.data).some((v) => v.includes(`{{${key}}}`))) {
      problems.push(`placeholder not filled: {{${key}}}`);
    }
  }
  // mammoth is what most readers of the body see; it must open the file and see the values
  try {
    const { value } = await mammoth.extractRawText({ buffer: output });
    // Headers and footers are not in mammoth's output
    const body = storyText(output, /^word\/document\.xml$/).replace(/\s+/g, ' ');
    const bodyExpect = (c.expect ?? []).filter((s) => body.includes(s.replace(/\s+/g, ' ')) && !c.mammothSkips?.includes(s));
    for (const s of bodyExpect) if (!value.replace(/\s+/g, ' ').includes(s.replace(/\s+/g, ' '))) problems.push(`mammoth misses: ${JSON.stringify(s.slice(0, 80))}`);
  } catch (e) {
    problems.push(`mammoth cannot read output: ${(e as Error).message}`);
  }
  return problems;
}

