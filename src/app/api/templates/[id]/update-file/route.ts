import { NextRequest, NextResponse } from 'next/server';
import { schedulePreview } from '@/lib/previews/templatePreview';
import connectDB from '@/lib/mongodb';
import DynamicTemplate from '@/models/DynamicTemplate';
import User from '@/models/User';
import { getCurrentUser, canEditTemplate, isAdminUser } from '@/lib/templateAuth';
import { uploadFile } from '@/lib/storage';
import { DocxFileError, notDocxReason } from '@/lib/docxProcessor';
import { extractFields, isEngineName, TemplateSyntaxError } from '@/lib/templateEngines';
import { formSchemaOf, mergeFields } from '@/lib/templateFields';
import { currentState, recordNextVersion } from '@/lib/templateVersions';
import { fetchTrustedFile, FileFetchError } from '@/lib/documents/fileUrls';
import { TEMPLATE_MAX_BYTES } from '@/lib/documents/templates';
import { checkRateLimit, generationRateLimit } from '@/lib/ratelimit';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: templateId } = await params;
    const session = await getCurrentUser();
    
    if (!session || !session.email) {
      return NextResponse.json(
        { success: false, error: 'Authentication required' },
        { status: 401 }
      );
    }

    await connectDB();
    const user = await User.findOne({ email: session.email.toLowerCase() });
    if (!user) {
      return NextResponse.json(
        { success: false, error: 'User not found' },
        { status: 404 }
      );
    }

    const limited = await checkRateLimit(generationRateLimit, `template-file:${user._id}`);
    if (limited) return limited;

    const userId = user._id.toString();
    const isAdmin = await isAdminUser();

    // Check if user can edit this template
    const canEdit = await canEditTemplate(templateId, userId, isAdmin);
    if (!canEdit) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: You do not have permission to edit this template' },
        { status: 403 }
      );
    }

    // Get the template
    const template = await DynamicTemplate.findOne({ id: templateId });
    if (!template) {
      return NextResponse.json(
        { success: false, error: 'Template not found' },
        { status: 404 }
      );
    }

    let docxBuffer: Buffer;
    let wordUrl: string;
    let requestedEngine: unknown;

    const reqContentType = request.headers.get('content-type') || '';
    if (reqContentType.includes('application/json')) {
      const body = await request.json().catch(() => ({}));
      if (typeof body.fileUrl !== 'string' || !body.fileUrl) {
        return NextResponse.json({ success: false, error: 'No fileUrl provided' }, { status: 400 });
      }
      docxBuffer = (await fetchTrustedFile(body.fileUrl, { maxBytes: TEMPLATE_MAX_BYTES })).buffer;
      const notDocx = notDocxReason(docxBuffer);
      if (notDocx) return NextResponse.json({ success: false, error: notDocx }, { status: 400 });
      wordUrl = body.fileUrl;
      requestedEngine = body.engine;
    } else {
      // Get file from form data
      const formData = await request.formData();
      const file = formData.get('file') as File;
      requestedEngine = formData.get('engine') ?? undefined;

      if (!file) {
        return NextResponse.json({ success: false, error: 'No file provided' }, { status: 400 });
      }
      if (!/\.docx$/i.test(file.name)) {
        return NextResponse.json({ success: false, error: 'Only DOCX files are allowed' }, { status: 400 });
      }
      if (file.size > TEMPLATE_MAX_BYTES) {
        return NextResponse.json({ success: false, error: 'File size must be less than 20MB' }, { status: 400 });
      }

      const bytes = await file.arrayBuffer();
      docxBuffer = Buffer.from(bytes);
      const notDocx = notDocxReason(docxBuffer);
      if (notDocx) return NextResponse.json({ success: false, error: notDocx }, { status: 400 });
      wordUrl = await uploadFile(
        docxBuffer,
        `templates/word/${templateId}`,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
    }

    if (requestedEngine !== undefined && requestedEngine !== null && requestedEngine !== '' && !isEngineName(requestedEngine)) {
      return NextResponse.json({ success: false, error: 'Choose Standard or Advanced.' }, { status: 400 });
    }
    const before = currentState(template);
    const engine = isEngineName(requestedEngine) ? requestedEngine : before.engine;
    // Fields of the new file (fails when it is not really a Word document or its tags don't fit the engine)
    const found = await extractFields(engine, docxBuffer).catch((e: unknown) => (e instanceof DocxFileError ? e : null));
    if (!found || found instanceof DocxFileError) {
      return NextResponse.json(
        { success: false, error: found?.message ?? 'That file is not a valid .docx document', ...(found instanceof TemplateSyntaxError ? { problems: found.problems } : {}) },
        { status: 400 }
      );
    }
    // The creator's labels, types and help texts are kept for fields still in the file
    const fields = mergeFields(found, before.fields);
    const placeholders = fields.map((f) => f.name);
    const formSchema = formSchemaOf(fields);
    template.wordUrl = wordUrl;
    template.engine = engine;
    template.fields = fields;
    template.placeholders = placeholders;
    template.formSchema = formSchema;
    template.updatedAt = new Date();
    // Explicitly mark arrays as modified for Mongoose to detect changes
    template.markModified('placeholders');
    template.markModified('formSchema');
    template.markModified('fields');
    await recordNextVersion(template, before);
    await template.save();
    // Verify placeholders were saved correctly
    const savedTemplate = await DynamicTemplate.findOne({ id: templateId });
    console.log('✅ Template saved. Verifying placeholders...');
    console.log('📋 Saved placeholders:', savedTemplate?.placeholders);
    console.log('📋 Saved formSchema count:', savedTemplate?.formSchema?.length || 0);
    
    if (savedTemplate && savedTemplate.placeholders.length !== placeholders.length) {
      console.error('⚠️ WARNING: Placeholders count mismatch!');
      console.error('   Expected:', placeholders.length);
      console.error('   Actual:', savedTemplate.placeholders.length);
    } else {
      console.log(`✅ Template ${templateId} file updated successfully with ${placeholders.length} placeholders`);
    }

    // Card preview (page 1, watermarked) after the response, so saving isn't slowed down
    schedulePreview(templateId);
    return NextResponse.json({
      success: true,
      message: 'Template file updated successfully',
      wordUrl,
      placeholders,
      formSchema,
      engine,
      fields,
      currentVersion: template.currentVersion,
    });

  } catch (error) {
    if (error instanceof FileFetchError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error('❌ Error updating template file:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to update template file' },
      { status: 500 }
    );
  }
}

