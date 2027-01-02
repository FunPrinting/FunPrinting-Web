import { NextRequest, NextResponse } from 'next/server';
import { isAdminSession, requireUser } from '@/lib/authz';
import connectDB from '@/lib/mongodb';
import DynamicTemplate from '@/models/DynamicTemplate';
import { canUseTemplate, TEMPLATE_OWNER_FIELDS, type TemplateOwnerFields } from '@/lib/templateAuth';
import { checkRateLimit, templatePreviewRateLimit } from '@/lib/ratelimit';
import { fillDocxTemplate } from '@/lib/docxProcessor';
import { formDataTooLarge, loadTemplateDocx, TemplateError } from '@/lib/documents/templates';
import { FileFetchError } from '@/lib/documents/fileUrls';
import { ConversionError } from '@/lib/documents/convert';
import { docxFirstPagePng } from '@/lib/previews/render';
import { withRequestLogger } from '@/lib/logger';

export const runtime = 'nodejs';
export const maxDuration = 120;

/**
 * POST /api/templates/[id]/preview { formData } → image/png
 *
 * Page 1 of the template filled with the caller's answers, ~600 px wide, with the
 * "FunPrinting preview" watermark burned in. Not stored anywhere (the answers are
 * personal). Signed-in users only, 10 per 10 minutes each. Private templates: only the
 * creator or an admin (others get 404). Paid templates may be previewed without a
 * purchase: the image is watermarked and shows only page 1.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  const limited = await checkRateLimit(templatePreviewRateLimit, `template-preview:${user.email.toLowerCase()}`);
  if (limited) return limited;
  const { id } = await params;
  const log = withRequestLogger(request, { userId: user.id, templateId: id });
  try {
    const body = await request.json().catch(() => ({}));
    const formData = body && typeof body === 'object' && body.formData && typeof body.formData === 'object' && !Array.isArray(body.formData) ? (body.formData as Record<string, unknown>) : {};
    if (formDataTooLarge(formData)) return NextResponse.json({ success: false, error: 'The details are too long.' }, { status: 413 });
    await connectDB();
    const meta = await DynamicTemplate.findOne({ id }).select(TEMPLATE_OWNER_FIELDS).lean<TemplateOwnerFields | null>();
    if (!meta || !canUseTemplate(meta, user, isAdminSession(user))) {
      return NextResponse.json({ success: false, error: 'Template not found' }, { status: 404 });
    }
    const { docx } = await loadTemplateDocx(id);
    const filled = await fillDocxTemplate(docx, formData);
    const png = await docxFirstPagePng(filled);
    return new NextResponse(new Uint8Array(png), {
      status: 200,
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'Content-Length': String(png.length) },
    });
  } catch (error) {
    if (error instanceof TemplateError || error instanceof FileFetchError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    if (error instanceof ConversionError) {
      log.error({ attempts: error.attempts }, 'template preview conversion failed');
      return NextResponse.json({ success: false, error: 'Previews are unavailable right now. Please try again later.' }, { status: 503 });
    }
    log.error({ err: error }, 'template preview failed');
    return NextResponse.json({ success: false, error: 'We couldn’t make the preview.' }, { status: 500 });
  }
}
