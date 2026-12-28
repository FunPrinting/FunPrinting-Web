/**
 * Rule-based parser for free-text print instructions ("2 copies colour spiral").
 * Always runs first; Gemini (gemini.ts) is only an enhancer for text these rules
 * can't read. The result is a proposal: the engine validates it against the shop
 * (isOptionAllowed) before anything changes.
 *
 * Pure module.
 */
import type { OptionChanges } from '@/lib/chatOrder/types';

export interface ParsedInstruction {
  changes: OptionChanges | null;
  /** Things the customer asked for that no shop option covers (e.g. "glossy paper"). */
  unsupported: string[];
  /** A phone number in the text, if any. */
  phone?: string;
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, single: 1, two: 2, double: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, fifty: 50, hundred: 100,
};

const UNSUPPORTED: Array<[RegExp, string]> = [
  [/\bletter(?:\s*size)?\b/, 'Letter size'],
  [/\ba[0125]\b/, 'that paper size'],
  [/\bglossy|matte\s*paper|card\s*stock|cardstock|bond\s*paper|photo\s*paper\b/, 'special paper'],
  [/\bhard\s*(?:cover|bound|binding)\b/, 'hardcover binding'],
  [/\bcomb\s*bind/, 'comb binding'],
];

/** "1-3, 5, 7–9" → [1,2,3,5,7,8,9]. Null if the text is not a page list. Max 2000 pages. */
export function parsePageList(text: string, maxPage = 2000): number[] | null {
  const cleaned = text
    .toLowerCase()
    .replace(/\b(pages?|pg|and|in|to be|colou?r(ed)?|only)\b/g, ' ')
    .replace(/[–—]|\bto\b/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\.$/, '')
    .trim();
  if (!/^[\d\s,\-&]+$/.test(cleaned) || !/\d/.test(cleaned)) return null;
  const out = new Set<number>();
  for (const part of cleaned.split(/[,&\s]+/)) {
    const t = part.trim();
    if (!t) continue;
    const range = t.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (a < 1 || b < a || b > maxPage || b - a > 2000) return null;
      for (let i = a; i <= b; i++) out.add(i);
    } else if (/^\d+$/.test(t)) {
      const n = Number(t);
      if (n < 1 || n > maxPage) return null;
      out.add(n);
    } else {
      return null;
    }
  }
  return out.size ? [...out].sort((x, y) => x - y) : null;
}

function findPhone(text: string): string | undefined {
  const m = text.replace(/[\s-]/g, '').match(/(?:\+?91)?([6-9]\d{9})\b/);
  return m ? m[1] : undefined;
}

export function parseInstruction(raw: string): ParsedInstruction {
  const text = ` ${raw.toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ')} `;
  const c: OptionChanges = {};

  // Copies: "2 copies", "x3", "3x", "two sets", "copies: 4"
  const copies =
    text.match(/\b(\d{1,3})\s*(?:copies|copy|sets?|nos?|pcs|times)\b/) ||
    text.match(/\bcopies\s*[:=]?\s*(\d{1,3})\b/) ||
    text.match(/(?:^|\s)x\s*(\d{1,3})\b/) ||
    text.match(/\b(\d{1,3})\s*x(?:\s|$)/);
  if (copies) c.copies = Number(copies[1]);
  else {
    const word = text.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|fifty|hundred)\s+(?:copies|copy|sets?)\b/);
    if (word) c.copies = NUMBER_WORDS[word[1]];
  }

  // Colour
  const colourPages = text.match(/\bpages?\s+([\d\s,\-–&and]+?)\s+(?:in\s+)?colou?r(?:ed)?\b/) || text.match(/\bcolou?r(?:ed)?\s+pages?\s*[:=]?\s*([\d\s,\-–&]+)/);
  const pages = colourPages ? parsePageList(colourPages[1]) : null;
  if (pages) {
    c.color = 'mixed';
    c.colorPages = pages;
  } else if (/\bmixed\b/.test(text)) {
    c.color = 'mixed';
  } else if (/\b(black\s*(?:and|&|n)\s*white|b\s*\/\s*w|b\s*&\s*w|bw|bnw|grey\s*scale|gray\s*scale|greyscale|grayscale|mono(?:chrome)?|no\s+colou?r)\b/.test(text)) {
    c.color = 'bw';
  } else if (/\b(colou?r(?:ed|ful)?|full\s*colou?r)\b/.test(text)) {
    c.color = 'color';
  }

  // Sides
  if (/\b(double|both|two|2)[\s-]*(?:sided|side|sides)\b|\bduplex\b|\bback\s*(?:to|2)\s*back\b|\bfront\s*(?:and|&)\s*back\b/.test(text)) c.sided = 'double';
  else if (/\b(single|one|1)[\s-]*(?:sided|side)\b|\bsimplex\b|\bone\s*side\s*only\b/.test(text)) c.sided = 'single';

  // Size
  if (/\ba3\b/.test(text)) c.pageSize = 'A3';
  else if (/\blegal\b/.test(text)) c.pageSize = 'Legal';
  else if (/\ba4\b/.test(text)) c.pageSize = 'A4';

  // Binding
  if (/\b(no|without|dont|don t|remove)\s+(?:any\s+)?(binding|spiral|staple|stapling)\b/.test(text)) c.binding = 'none';
  else if (/\bspiral\b/.test(text)) c.binding = 'spiral';
  else if (/\b(perfect|glue|glued|paperback)\s*(?:bind|binding|bound)\b|\bperfect\s*bind/.test(text)) c.binding = 'perfect';
  else if (/\bstapl(?:e|ed|er|ing)\b/.test(text)) c.binding = 'staple';
  else if (/\b(bind|binding|bound)\b/.test(text) && !/\bhard\s*(?:cover|bound|binding)\b|\bcomb\b/.test(text)) c.binding = 'any';

  // Finishing
  if (/\b(no|without|dont|don t)\s+laminat/.test(text)) c.lamination = false;
  else if (/\blaminat(?:e|ed|ion|ing)\b/.test(text)) c.lamination = true;
  if (/\b(no|without|dont|don t)\s+(?:a\s+)?plastic\s*(?:file|folder|sleeve|cover)\b/.test(text)) c.plasticFile = false;
  else if (/\bplastic\s*(?:file|folder|sleeve|cover)\b|\bfile\s*folder\b/.test(text)) c.plasticFile = true;

  const unsupported = UNSUPPORTED.filter(([re]) => re.test(text)).map(([, label]) => label);
  const phone = findPhone(raw);
  return { changes: Object.keys(c).length ? c : null, unsupported, ...(phone ? { phone } : {}) };
}
