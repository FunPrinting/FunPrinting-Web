import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/authz';
import { decodeBase64File, fetchTrustedFile, FileFetchError } from '@/lib/documents/fileUrls';
import { TEMPLATE_MAX_BYTES } from '@/lib/documents/templates';
import { DocxFileError } from '@/lib/docxProcessor';
import { detectEngine, extractFields, isEngineName, TemplateSyntaxError } from '@/lib/templateEngines';

export const runtime = 'nodejs';

/**
 * POST /api/extract-placeholders { fileUrl } | { docxBuffer (base64) }, optional `engine`
 * Reads the fields of a Word file the user uploaded (template creation and editing).
 * Returns `{ engine, suggestedEngine, fields, placeholders }`: without `engine`, the one the
 * file suggests is used. `placeholders` (top-level field names, sorted) is kept for older clients.
 * A document whose tags don't fit together gets 400 with `problems`.
 */
export async function POST(request: NextRequest) {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  try {
    const { docxBuffer, fileUrl, engine: requested } = await request.json().catch(() => ({}));
    if (!docxBuffer && !fileUrl) {
      return NextResponse.json({ success: false, error: 'Document buffer or file URL is required' }, { status: 400 });
    }
    if (requested !== undefined && requested !== null && !isEngineName(requested)) {
      return NextResponse.json({ success: false, error: 'Choose Standard or Advanced.' }, { status: 400 });
    }
    const buffer = fileUrl ? (await fetchTrustedFile(fileUrl, { maxBytes: TEMPLATE_MAX_BYTES })).buffer : decodeBase64File(docxBuffer, TEMPLATE_MAX_BYTES);
    const suggestedEngine = detectEngine(buffer);
    const engine = requested ?? suggestedEngine;
    // Same readers as creation and filling: headers, footers, notes and text boxes too
    const fields = await extractFields(engine, buffer);
    const placeholders = fields.map((f) => f.name).sort();
    return NextResponse.json({ success: true, engine, suggestedEngine, fields, placeholders, count: placeholders.length });
  } catch (error) {
    if (error instanceof FileFetchError) return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    if (error instanceof TemplateSyntaxError) return NextResponse.json({ success: false, error: error.message, problems: error.problems }, { status: 400 });
    if (error instanceof DocxFileError) return NextResponse.json({ success: false, error: error.message }, { status: 422 });
    return NextResponse.json({ success: false, error: 'Failed to extract placeholders from document' }, { status: 422 });
  }
}
