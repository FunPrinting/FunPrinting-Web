import { describe, expect, it } from 'vitest';
import { closestNames, editDistance, highlightParts, highlightRanges, matchWord, normalise, popularity, queryTokens, recencyBoost, searchTemplates, textScore, tokenise, type SearchDoc } from '../search';
import { addRecent } from '../recentSearches';

const NOW = Date.parse('2026-06-01T00:00:00Z');
const doc = (over: Partial<SearchDoc> & { id: string; name: string }): SearchDoc => ({ createdAt: '2025-01-01', ...over });
const DOCS: SearchDoc[] = [
  doc({ id: 'cd', name: 'Compiler Design Lab File', description: 'Practical file for CD lab', creatorName: 'Riya Sharma', fields: ['Student Name', 'Roll Number'] }),
  doc({ id: 'os', name: 'Operating Systems Lab', description: 'OS practicals with shell scripts', creatorName: 'Aman Verma', fields: ['roll_no', 'Batch'] }),
  doc({ id: 'cv', name: 'Résumé for freshers', description: 'One page CV', creatorName: 'Fun Printing' }),
  doc({ id: 'af', name: 'Assignment front page', description: 'College assignment cover', fields: ['Subject', 'Teacher Name'] }),
  doc({ id: 'hi', name: 'Pariyojana report (प्रोजेक्ट रिपोर्ट)', description: 'Hindi project report ka format' }),
];
const ids = (q: string) => searchTemplates(DOCS, q, NOW).map((h) => h.doc.id);

describe('normalise / tokenise', () => {
  it('lower-cases, removes accents and punctuation', () => {
    expect(normalise('  Résumé, for FRESHERS!! ')).toBe('resume for freshers');
    expect(tokenise('roll_no/Batch-2')).toEqual(['roll', 'no', 'batch', '2']);
    expect(tokenise('')).toEqual([]);
  });
  it('keeps Devanagari words whole (vowel signs are not stripped)', () => {
    expect(tokenise('प्रोजेक्ट रिपोर्ट')).toEqual(['प्रोजेक्ट', 'रिपोर्ट']);
  });
  it('drops stop words from queries unless nothing else is left', () => {
    expect(queryTokens('report of the lab')).toEqual(['report', 'lab']);
    expect(queryTokens('project ka format')).toEqual(['project', 'format']);
    expect(queryTokens('the')).toEqual(['the']);
  });
});

describe('fuzzy matching', () => {
  it('edit distance counts a swap of neighbouring letters as one edit', () => {
    expect(editDistance('complier', 'compiler')).toBe(1);
    expect(editDistance('kitten', 'sitting')).toBe(3);
    expect(editDistance('abc', 'abc')).toBe(0);
  });
  it('matches exact words, prefixes, plurals and one typo in words of 5+ letters', () => {
    expect(matchWord('compiler', 'compiler')).toBe(1);
    expect(matchWord('comp', 'compiler')).toBeGreaterThan(0.75);
    expect(matchWord('compilers', 'compiler')).toBe(0.7);
    expect(matchWord('complier', 'compiler')).toBe(0.6);
    expect(matchWord('complie', 'compiler')).toBe(0.45);
    // Short words need to be exact or a prefix
    expect(matchWord('lbs', 'lab')).toBe(0);
    expect(matchWord('xyz', 'compiler')).toBe(0);
  });
});

describe('score and rank', () => {
  it('finds by prefix, typo, accent and case', () => {
    expect(ids('comp')[0]).toBe('cd');
    expect(ids('complier')[0]).toBe('cd');
    expect(ids('resume')[0]).toBe('cv');
    expect(ids('RÉSUMÉ')[0]).toBe('cv');
  });
  it('searches the creator, field names and description', () => {
    expect(ids('aman')).toEqual(['os']);
    expect(ids('teacher')).toEqual(['af']);
    expect(ids('shell')).toEqual(['os']);
    expect(ids('रिपोर्ट')).toEqual(['hi']);
    expect(ids('pariyojana')).toEqual(['hi']);
  });
  it('a name match ranks above a description match', () => {
    const docs = [doc({ id: 'desc', name: 'Cover page', description: 'for the compiler lab' }), doc({ id: 'name', name: 'Compiler notes' })];
    expect(searchTemplates(docs, 'compiler', NOW).map((h) => h.doc.id)).toEqual(['name', 'desc']);
  });
  it('multi-word queries need every word; partial matches only when nothing matches all', () => {
    expect(ids('lab file')).toEqual(['cd']);
    expect(ids('lab roll')).toEqual(['cd', 'os']);
    const partial = searchTemplates(DOCS, 'compiler zebra', NOW);
    expect(partial.map((h) => h.doc.id)).toEqual(['cd']);
    expect(partial[0].matched).toBe(1);
    expect(textScore(DOCS[0], ['compiler', 'zebra']).score).toBeLessThan(textScore(DOCS[0], ['compiler']).score);
  });
  it('popularity (uses, rating) and recency break ties between equal text matches', () => {
    const docs = [doc({ id: 'new', name: 'Lab file' }), doc({ id: 'used', name: 'Lab file', uses: 50 }), doc({ id: 'rated', name: 'Lab file', ratingAvg: 4.9, ratingCount: 40, uses: 50 })];
    expect(searchTemplates(docs, 'lab', NOW).map((h) => h.doc.id)).toEqual(['rated', 'used', 'new']);
  });
  it('popularity math', () => {
    expect(popularity({})).toBe(1);
    expect(popularity({ uses: 100 })).toBeCloseTo(1 + 0.15 * Math.log(101), 5);
    // One 5★ review barely moves it; forty do
    expect(popularity({ ratingAvg: 5, ratingCount: 1 })).toBeCloseTo(1 + 0.1 * (20 / 6 - 3), 5);
    expect(popularity({ ratingAvg: 5, ratingCount: 40 })).toBeGreaterThan(1.17);
    expect(popularity({ ratingAvg: 1, ratingCount: 40 })).toBeLessThan(0.83);
  });
  it('recency boost fades from 1.1 to 1', () => {
    expect(recencyBoost(NOW, NOW)).toBeCloseTo(1.1, 5);
    expect(recencyBoost(NOW - 365 * 86_400_000, NOW)).toBeLessThan(1.002);
    expect(recencyBoost(undefined, NOW)).toBe(1);
  });
  it('an empty query returns nothing', () => {
    expect(ids('  ')).toEqual([]);
  });
});

describe('highlight', () => {
  it('bolds the matched prefix or the whole fuzzy-matched word', () => {
    expect(highlightRanges('Compiler Design Lab File', 'comp la')).toEqual([[0, 4], [16, 18]]);
    expect(highlightRanges('Compiler Design', 'complier')).toEqual([[0, 8]]);
    expect(highlightRanges('Résumé', 'resu')).toEqual([[0, 4]]);
    expect(highlightParts('Compiler Design', [[0, 4]])).toEqual([{ text: 'Comp', bold: true }, { text: 'iler Design', bold: false }]);
  });
});

describe('did you mean', () => {
  it('suggests the closest names for a query with no results', () => {
    expect(ids('kompilar dezine')).toEqual([]);
    expect(closestNames(DOCS, 'kompilar dezine').map((d) => d.id)[0]).toBe('cd');
    expect(closestNames(DOCS, 'qqqq')).toEqual([]);
  });
});

describe('recent searches', () => {
  it('keeps the newest first, no duplicates, at most 10', () => {
    let list: string[] = [];
    for (let i = 0; i < 12; i++) list = addRecent(list, `q${i}`);
    expect(list).toHaveLength(10);
    expect(list[0]).toBe('q11');
    expect(addRecent(['Lab', 'os'], 'lab')).toEqual(['lab', 'os']);
    expect(addRecent(['a'], '  ')).toEqual(['a']);
  });
});
