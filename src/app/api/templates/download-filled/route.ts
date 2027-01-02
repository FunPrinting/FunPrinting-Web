import { NextRequest, NextResponse } from 'next/server';
import { isAdminSession, requireUser } from '@/lib/authz';
import connectDB from '@/lib/mongodb';
import DynamicTemplate from '@/models/DynamicTemplate';
import { checkRateLimit, generationRateLimit, getClientIdentifier } from '@/lib/ratelimit';
import { DocxFileError, fillDocxTemplate } from '@/lib/docxProcessor';
import { uploadGeneratedFile } from '@/lib/documents/generatedFiles';
import { withRequestLogger } from '@/lib/logger';
import { decodeBase64File, fetchTrustedFile, FileFetchError } from '@/lib/documents/fileUrls';
import { formDataTooLarge, TEMPLATE_MAX_BYTES } from '@/lib/documents/templates';

export const runtime = 'nodejs';

/**
 * POST /api/templates/download-filled { fileUrl | docxBuffer, formData }
 * Fills a Word file the user is building a template from (preview download).
 * A file that belongs to a saved template may only be filled by its creator or an admin;
 * everyone else fills templates through generate-fill-pdf, which checks payment.
 */
export async function POST(request: NextRequest) {
  // Each call fills a document and stores it, like generate-fill-pdf
  const limited = await checkRateLimit(generationRateLimit, getClientIdentifier(request));
  if (limited) return limited;
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  const log = withRequestLogger(request, { userId: user.id });
  try {
    const { docxBuffer, fileUrl, formData } = await request.json().catch(() => ({}));
    if (!docxBuffer && !fileUrl) {
      return NextResponse.json({ success: false, error: 'No document buffer or file URL provided' }, { status: 400 });
    }
    if (!formData || typeof formData !== 'object' || Object.keys(formData).length === 0) {
      return NextResponse.json({ success: false, error: 'No form data provided' }, { status: 400 });
    }
    if (formDataTooLarge(formData)) {
      return NextResponse.json({ success: false, error: 'The details are too long.' }, { status: 413 });
    }
    if (fileUrl) {
      if (typeof fileUrl !== 'string') return NextResponse.json({ success: false, error: 'Invalid file URL' }, { status: 400 });
      await connectDB();
      const owner = await DynamicTemplate.findOne({ $or: [{ wordUrl: fileUrl }, { pdfUrl: fileUrl }] })
        .select('createdByUserId createdByEmail createdBy')
        .lean<{ createdByUserId?: unknown; createdByEmail?: string; createdBy?: string } | null>();
      const mine =
        !owner ||
        isAdminSession(user) ||
        String(owner.createdByUserId ?? '') === String(user.id) ||
        (Boolean(user.email) && [owner.createdByEmail, owner.createdBy].some((e) => e?.toLowerCase() === user.email?.toLowerCase()));
      if (!mine) return NextResponse.json({ success: false, error: 'Use the template page to fill this template.' }, { status: 403 });
    }
    const buffer = fileUrl ? (await fetchTrustedFile(fileUrl, { maxBytes: TEMPLATE_MAX_BYTES })).buffer : decodeBase64File(docxBuffer, TEMPLATE_MAX_BYTES);
    const filled = await fillDocxTemplate(buffer, formData);
    // Holds the user's details: deleted automatically (GeneratedFile, cleanup cron)
    const downloadUrl = await uploadGeneratedFile(filled, 'filled-documents', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', { kind: 'filled', userId: user.id });
    return NextResponse.json({ success: true, downloadUrl, message: 'Document generated successfully' });
  } catch (error) {
    if (error instanceof FileFetchError) return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    if (error instanceof DocxFileError) return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    log.error({ err: error }, 'filled download failed');
    return NextResponse.json({ success: false, error: 'Failed to generate document' }, { status: 500 });
  }
}
