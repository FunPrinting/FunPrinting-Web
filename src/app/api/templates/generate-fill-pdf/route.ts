import { NextRequest, NextResponse, after } from 'next/server';
import { v4 as uuidv4 } from 'uuid';
import { DocxFileError } from '@/lib/docxProcessor';
import { FieldValidationError, fillTemplateDocx } from '@/lib/templateEngines/fill';
import { uploadGeneratedFile } from '@/lib/documents/generatedFiles';
import { jobStore, JobStoreError } from '@/lib/jobStore';
import { generationRateLimit, getClientIdentifier, checkRateLimit } from '@/lib/ratelimit';
import { isAdminSession, requireUser } from '@/lib/authz';
import { canViewTemplate } from '@/lib/templateAuth';
import { checkTemplateAccess, releaseTemplateGeneration, type TemplateAccess } from '@/lib/payments/templateAccess';
import { withRequestLogger, logger } from '@/lib/logger';
import { docxToPdf, ConversionError } from '@/lib/documents/convert';
import { FileFetchError } from '@/lib/documents/fileUrls';
import { formDataTooLarge, loadTemplateDocx, TemplateError } from '@/lib/documents/templates';
import { recordTemplateUse } from '@/lib/templates/uses';

export const runtime = 'nodejs';
export const maxDuration = 300;

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** Converts the filled document to PDF after the response is sent; the client polls generation-status. */
async function convertInBackground(jobId: string, userId: string, filled: Buffer, wordUrl: string, createdAt: number) {
  try {
    const { pdf, provider } = await docxToPdf(filled);
    const pdfUrl = await uploadGeneratedFile(pdf, `filled-documents/${jobId}`, 'application/pdf', { kind: 'filled', userId });
    await jobStore.set(jobId, { jobId, userId, wordUrl, pdfUrl, status: 'completed', createdAt });
    logger.info({ jobId, provider }, 'template PDF ready');
  } catch (err) {
    const error = err instanceof ConversionError ? 'PDF conversion is unavailable right now. You can still download the Word document.' : 'PDF conversion failed. You can still download the Word document.';
    logger.error({ jobId, err: err instanceof Error ? err.message : err, attempts: err instanceof ConversionError ? err.attempts : undefined }, 'template PDF conversion failed');
    // Nothing to answer from here; the client gives up polling after a few minutes
    await jobStore.set(jobId, { jobId, userId, wordUrl, status: 'failed', error, createdAt }).catch((e) => logger.error({ jobId, err: e instanceof Error ? e.message : e }, 'could not save failed template job'));
  }
}

/**
 * POST /api/templates/generate-fill-pdf { templateId, formData, paymentRef? }
 * Fills the template's Word file, returns its URL and a jobId at once, and converts
 * it to PDF in the background (poll /api/templates/generation-status/<jobId>).
 */
export async function POST(request: NextRequest) {
  const limited = await checkRateLimit(generationRateLimit, getClientIdentifier(request));
  if (limited) return limited;
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  const log = withRequestLogger(request, { userId: user.id });

  let counted: TemplateAccess | null = null;
  try {
    const body = await request.json().catch(() => ({}));
    const { templateId, paymentRef } = body;
    if (formDataTooLarge(body.formData)) {
      return NextResponse.json({ success: false, error: 'The details are too long.' }, { status: 413 });
    }
    // A private template can only be filled by its owner (or an admin), as on GET /api/templates/[id]
    if (typeof templateId === 'string' && templateId && !(await canViewTemplate(templateId, user.id, isAdminSession(user)))) {
      return NextResponse.json({ success: false, error: 'Template not found' }, { status: 404 });
    }
    const access = await checkTemplateAccess(templateId, body.formData, paymentRef, user);
    if (access instanceof NextResponse) return access;
    counted = access;
    const formData = access.formData;
    if (!templateId || !formData) {
      return NextResponse.json({ success: false, error: 'templateId and formData are required' }, { status: 400 });
    }

    // A purchase gets the version it was bought at; everyone else the current one
    const { template, docx, engine, fields } = await loadTemplateDocx(templateId, access.paid ? access.versionN : null);
    const filled = await fillTemplateDocx({ docx, engine, fields, formData });
    const jobId = uuidv4();
    // Filled documents hold personal details: deleted automatically (GeneratedFile, cleanup cron)
    const wordUrl = await uploadGeneratedFile(filled, `filled-documents/${jobId}`, DOCX_MIME, { kind: 'filled', userId: user.id });
    const createdAt = Date.now();
    await jobStore.set(jobId, { jobId, userId: user.id, wordUrl, status: 'processing', createdAt });

    // after() keeps the function alive until the conversion finishes
    after(() => convertInBackground(jobId, user.id, filled, wordUrl, createdAt));
    // The buyer has their document: the creator's held Route share can go (docs/PAYOUTS.md)
    if (access.paid) {
      const referenceId = access.referenceId;
      after(async () => {
        const { releaseCreatorTransfer } = await import('@/lib/payments/refunds');
        await releaseCreatorTransfer(referenceId).catch((err) => logger.error({ err, referenceId }, 'creator transfer release failed'));
      });
    }
    log.info({ jobId, templateId }, 'template document generated');
    if (!access.paid) await recordTemplateUse(templateId, user); // free uses: review eligibility and search ranking (never throws)

    return NextResponse.json({
      success: true,
      jobId,
      wordUrl,
      templateName: template.name,
      status: 'processing',
      message: 'Document generated. PDF conversion in progress...',
    });
  } catch (error) {
    // A failed attempt must not use up one of the buyer's generations
    if (counted) await releaseTemplateGeneration(counted).catch((err) => log.error({ err }, 'could not release template generation'));
    if (error instanceof FieldValidationError) {
      return NextResponse.json({ success: false, error: error.message, problems: error.problems }, { status: 400 });
    }
    if (error instanceof DocxFileError) return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    if (error instanceof TemplateError || error instanceof FileFetchError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    if (error instanceof JobStoreError) {
      log.error({ err: error.cause }, 'template job store unavailable');
      return NextResponse.json({ success: false, error: 'The document service is busy. Please try again in a moment.' }, { status: 503 });
    }
    log.error({ err: error }, 'template generation failed');
    return NextResponse.json({ success: false, error: 'Failed to generate document' }, { status: 500 });
  }
}
