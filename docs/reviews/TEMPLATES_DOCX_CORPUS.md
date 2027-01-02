# Templates: .docx corpus test

Question from the owner: "have you tested templates with all kinds of docx and checked they work properly?"
Before this, only small hand-written XML files were tested. This run pushes 32 realistic .docx files through the real pipeline and fixes what broke.

## What was run

| Layer | How | Where |
|---|---|---|
| Extract + fill (CI) | 19 cases built in memory (the `docx` library writes Word-like XML; raw XML is added where the library can't produce it). For each case: `extractPlaceholders` must equal the expected set with no duplicates, then `fillDocxTemplate` runs. The output must be a valid zip in which every XML part parses with @xmldom, no part is lost, every expected value appears in every story (body, headers, footers, notes, text boxes), no filled `{{key}}` is left, untouched braces survive, mammoth reads the values, the content type is plain .docx, no macros remain, and the fill takes under 5 s. | `src/lib/__tests__/docxCorpus.test.ts`, cases in `scripts/test-corpus/cases.ts`, checks in `scripts/test-corpus/checks.ts` |
| Other producers (local) | The same checks on 10 cases round-tripped through LibreOffice Writer (docx → odt → docx), on typed HTML imported by LibreOffice and by macOS `textutil`, and on a real Word 97 `.doc` written by LibreOffice and renamed `.docx`. | `node scripts/test-corpus/make-docx-corpus.ts` → `scripts/test-corpus/out/` (git-ignored) |
| PDF (local) | Each filled file goes through LibreOffice 25.8, called the same way as `src/lib/libreoffice.ts`. pdfjs-dist then checks that the PDF opens, the page count, that a landscape section stays landscape, and that the values are in the PDF text. With `--png`, page 1 of 4 files is rendered to PNG. | `LIBREOFFICE_PATH=… node scripts/test-corpus/convert-check.mjs --png` |
| API (CI) | c05 (headers and notes), c09 (Hindi and other Unicode) and c06 (text boxes) go through create (uploaded file, placeholders read by the server) → GET (form fields) → generate-fill-pdf (converter mocked). The stored filled .docx is checked, and so is the buffer sent to the converter. An encrypted upload is refused with a reason. | `src/app/api/templates/__tests__/corpus.integration.test.ts` |
| Routes (CI) | `/api/extract-placeholders` lists header, footer, note, Hindi and spaced names. `/api/upload-raw-file` explains .doc and password-protected files. | `src/lib/documents/__tests__/routes.test.ts` |

## Results (after fixes)

"PDF" is the LibreOffice conversion of the filled file. "n/a" means the file is refused before filling, which is the expected result for those cases.

| Case | Producer | Extract | Fill | PDF | Advanced engine | Notes |
|---|---|---|---|---|---|---|
| c01 plain paragraphs | docx lib, LibreOffice | ok | ok | ok (1 p) | same as Standard | Matching ignores case (`{{department}}`). |
| c02 placeholder split across runs: `{{` bold, `Full` italic, ` Name}}`; proofErr, bookmark, w:lang, one character per run, tracked insertion, tab | docx lib, LibreOffice | ok | ok | ok | same as Standard | The value takes the first run's formatting (bold here). |
| c03 one name 40×, 60 distinct names | docx lib | ok | ok | ok (2 p) | same as Standard | |
| c04 tables, nested table, column span, vertical merge | docx lib, LibreOffice | ok | ok | ok | same as Standard | The first fixture gave the nested table 100-twip columns (docx-library default), which LibreOffice draws too narrow to show text. Fixed in the fixture; not a product issue. |
| c05 headers/footers (first, odd, even), PAGE field, footnote, endnote, comment | docx lib, LibreOffice | ok (after fix 1) | ok | ok (3 p) | same as Standard | Placeholders in comments are not fields and are not filled, because comments are not printed. |
| c06 text box: DrawingML `wps:txbx` + VML fallback in `mc:AlternateContent`; VML-only box | docx lib, LibreOffice | ok | ok | ok | same as Standard | Both copies are filled. mammoth reads only the fallback copy, and LibreOffice draws the DrawingML copy. |
| c07 numbered and bulleted lists, hyperlink text, PAGE/NUMPAGES, complex DATE field, `w:fldSimple` | docx lib, LibreOffice | ok | ok | ok | same as Standard | mammoth skips `fldSimple` text; the XML and the PDF have it. |
| c08 image, page break, portrait + landscape sections, double page border | docx lib, LibreOffice | ok | ok | ok (3 p, 1 landscape) | same as Standard | `src/lib/templateBorders.ts` sets the CSS border for the favourites UI. It does not touch .docx files. Page borders inside the .docx are kept as-is. |
| c09 Hindi name and value, smart quotes, emoji, Arabic, 2,000-character value, multi-line value, `< & > " ' ]]> <w:t>`, value `{{Other}}` | docx lib, LibreOffice | ok (after fix 1) | ok | ok | same as Standard | Rendered PNG checked: Devanagari shaping is correct, Arabic is right-to-left, `\n` becomes a line break, the long value wraps, and `{{Other}}` inside a value is not filled again. pdfjs pulls Devanagari and emoji out of the PDF in a different order than they were written, so the script only notes them and does not fail on them. |
| c10a no placeholders | docx lib | ok (empty) | ok | ok | same as Standard | The page shows its "No placeholders found" message. |
| c10b `{{Name` unclosed, `{{ }}`, `{Name}`, `{{{{x}}}}`, C code, JSX `style={{ color: 'red' }}`, `{{a: 1}}` | docx lib, LibreOffice | ok | ok | ok | refused: stray `{{`/`}}` are template errors (400 listing them) | All of these are left unchanged. In `{{{{x}}}}`, the inner `{{x}}` is a field. |
| c10c .docm renamed .docx | docx lib | ok | ok (after fix 3) | ok | same as Standard | |
| c10d .dotx renamed .docx | docx lib | ok | ok (after fix 3) | ok | same as Standard | |
| c10e .doc (Word 97), synthetic and a real file from LibreOffice | | refused | refused | n/a | refused, same message | The user is told it is a Word 97-2003 file and to save it as .docx (fix 3). |
| c10f password-protected .docx (compound file with an `EncryptedPackage` stream) | synthetic | refused | refused | n/a | refused, same message | The user is told the file is password-protected and how to remove the password (fix 3). See the limitations for why only a synthetic file was tested. |
| c10g corrupt zip (a docx cut in half) | docx lib | refused | refused | n/a | refused, same message | The user is told the file is damaged and asked to re-save it. |
| c10h 15.2 MB docx, three incompressible images | docx lib | ok | ok (75 ms on disk, about 1.6 s in vitest) | ok (2 p, 6.5 s) | same as Standard | |
| c10i content controls (block, inline, one bound to customXml) | docx lib, LibreOffice | ok | ok (after fix 4) | ok (after fix 4) | same as Standard | |
| c10j self-closing `<w:t xml:space="preserve"/>` before a split placeholder; `{{ Spaced Name }}` | docx lib | ok (after fix 1) | ok (after fix 2) | ok | same as Standard | |
| lo-html: HTML with split bold/italic/colour, table, list, Hindi name, `<pre>` code | LibreOffice HTML import | ok | ok | ok | same as Standard | |
| textutil-html: the same HTML | macOS textutil | ok | ok | ok | same as Standard | |

Totals: 32/32 pass the extract and fill checks, and 32/32 pass the PDF check. LibreOffice takes about 3.5 s per document, and 6 s with images.

## Advanced engine (docxtemplater)
The "Advanced engine" column is the same in-memory corpus through `getEngine('docxtemplater')`
(`src/lib/__tests__/docxCorpus.test.ts`, "docx template corpus, docxtemplater engine"): same field
names, same fill checks. The only difference is c10b. Standard leaves `{{Name` (unclosed), `{{{{x}}}}` and
stray `}}` in code as text; docxtemplater's parser treats them as broken tags and refuses the file with the
list of problems. `detectEngine` suggests Standard for such files (no `{{#`, `{{/`, `{{^`), so a creator only
meets this by choosing Advanced. JSX such as `style={{ color: 'red' }}` alone is written back unchanged by
both engines. Endnotes are not templated by the free docxtemplater core; a small module adds
`word/endnotes.xml` so c05 passes. Advanced-only cases (lists over table rows and paragraphs, nested
lists, yes/no and `{{^…}}`, loop tags split over runs, a list in the header, Hindi names, unclosed list,
missing data, photos) are in `src/lib/__tests__/templateEngines.test.ts`.

## Bugs found and fixed

1. **Some placeholders never became form fields** (`3f5ffc7`). The create page lists fields through `/api/extract-placeholders`. That route read the text with mammoth, which skips headers, footers and text boxes, and both readers only accepted ASCII names that start with a letter. As a result, `{{College}}` in a header, `{{पूरा नाम}}`, `{{Father’s Name}}` and `{{ Name }}` were filled if a value was sent, but the form never asked for them, so the printout kept the raw `{{…}}`. Now the route uses `extractPlaceholders`, which reads every story. A name may start with a letter in any script and contain letters, combining marks, digits, spaces and `_ . - ' ’`. Runs of spaces (including non-breaking spaces) collapse to one. Code such as `style={{ color: 'red' }}` is still ignored.
2. **An empty self-closing `<w:t xml:space="preserve"/>` hid the runs after it** (`fdda2d4`). The regex for text nodes read it as an opening tag, so a placeholder split after it was not filled.
3. **Unclear refusals, and renamed .docm/.dotx files that Word won't open** (`6caeb2f`). A .doc file or a password-protected .docx got the message "Only Word (.docx) and PDF files can be uploaded". The upload, extract, create, update-file and download-filled routes now say what the file is and what to do. A .docm or .dotx renamed to .docx kept its macro or template content type, so Word refused to open the filled file. The filled file is now declared as a .docx and its macros are removed.
4. **Data-bound content controls showed the raw placeholder** (`7e10086`). Word cover-page fields such as Title and Company are content controls bound to customXml or document properties. Word and LibreOffice redisplay the value from that data part, so the PDF showed `{{College}}` even though the control's own text was filled. Placeholders in `customXml/item*.xml` and `docProps/*.xml` are now replaced too.

## Known limitations (not changed)

- **.doc (Word 97-2003) is not supported.** It is refused with a message asking the user to save it as .docx. The upload page already says so.
- **Password-protected files are not supported.** They are refused with a message. Only a synthetic compound file was tested: LibreOffice 25.8 ignores a password given on the command line (it wrote an unencrypted file), and the UNO-script attempt timed out. Detection depends only on the `EncryptedPackage` stream name, which every Office-encrypted .docx has.
- **Placeholders in comments are not fields.** They are not filled because comments are not printed.
- **A placeholder must sit inside one paragraph.** One that spans a paragraph break, or that is half inside a text box, is not found. Word users don't produce this by normal typing.
- **Text in tracked deletions (`w:delText`) is ignored.** A placeholder half inside deleted text is not found. Accepting all changes before upload avoids this.
- **Multi-line values** become line breaks (`<w:br/>`) inside the same paragraph, not new paragraphs. List numbering and paragraph spacing therefore do not repeat for each line.
- **A filled value takes the formatting of the first run of the placeholder.** With `{{` in bold, the whole value is bold.
- **`/api/extract-placeholders` no longer returns the unused `text` preview**, and it lists fields in alphabetical order, as it did before.
- **Hindi and emoji in PDF text extraction:** pdfjs returns the glyphs in a different order. The rendered PDF is correct (PNG checked).
- **`/api/parse-docx-structure` only counts pages** (through `countPages`). It doesn't parse the structure, so the corpus has nothing to test there beyond the page counts that convert-check already covers.

## How to rerun

```bash
env -i PATH="$PATH" HOME="$HOME" npx vitest run src/lib/__tests__/docxCorpus.test.ts src/app/api/templates/__tests__/corpus.integration.test.ts
export LIBREOFFICE_PATH=/Applications/LibreOffice.app/Contents/MacOS/soffice
node scripts/test-corpus/make-docx-corpus.ts      # writes scripts/test-corpus/out/{source,filled,manifest.json}
node scripts/test-corpus/convert-check.mjs --png  # out/pdf, out/png, out/convert-results.json
```
