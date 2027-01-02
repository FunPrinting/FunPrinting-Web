import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/authz';
import { decodeBase64File, fetchTrustedFile, FileFetchError } from '@/lib/documents/fileUrls';
import { TEMPLATE_MAX_BYTES } from '@/lib/documents/templates';
import { DocxFileError, extractPlaceholders } from '@/lib/docxProcessor';

export const runtime = 'nodejs';


/**
 * POST /api/extract-placeholders { fileUrl } | { docxBuffer (base64) }
 * Lists the {{placeholders}} in a Word file the user uploaded (template creation).
 * Uses extractPlaceholders, so the form shows exactly the fields that filling replaces.
 */
export async function POST(request: NextRequest) {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  try {
    const { docxBuffer, fileUrl } = await request.json().catch(() => ({}));
    if (!docxBuffer && !fileUrl) {
      return NextResponse.json({ success: false, error: 'Document buffer or file URL is required' }, { status: 400 });
    }
    const buffer = fileUrl ? (await fetchTrustedFile(fileUrl, { maxBytes: TEMPLATE_MAX_BYTES })).buffer : decodeBase64File(docxBuffer, TEMPLATE_MAX_BYTES);
    // Same reader as template creation and filling: headers, footers, notes and text boxes too
    const placeholders = (await extractPlaceholders(buffer)).sort();
    return NextResponse.json({ success: true, placeholders, count: placeholders.length });
  } catch (error) {
    if (error instanceof FileFetchError) return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    if (error instanceof DocxFileError) return NextResponse.json({ success: false, error: error.message }, { status: 422 });
    return NextResponse.json({ success: false, error: 'Failed to extract placeholders from document' }, { status: 422 });
  }
}
