import { NextRequest, NextResponse } from 'next/server';
import { schedulePreview } from '@/lib/previews/templatePreview';
import connectDB from '@/lib/mongodb';
import DynamicTemplate from '@/models/DynamicTemplate';
import { uploadFile } from '@/lib/storage';
import { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType } from 'docx';
import { v4 as uuidv4 } from 'uuid';
import { getCurrentUser } from '@/lib/templateAuth';
import User from '@/models/User';
import { DocxFileError, generateFormSchema, notDocxReason } from '@/lib/docxProcessor';
import { detectEngine, extractFields, TemplateSyntaxError } from '@/lib/templateEngines';
import { formSchemaOf, textField, type TemplateEngineName, type TemplateField } from '@/lib/templateFields';
import { recordFirstVersion } from '@/lib/templateVersions';
import { fetchTrustedFile, FileFetchError, isTrustedFileUrl } from '@/lib/documents/fileUrls';
import { engineSchema, placeholdersSchema, TEMPLATE_MAX_BYTES, templateFieldsSchema, wordContentSchema } from '@/lib/documents/templates';
import { TEMPLATE_CATEGORIES } from '@/lib/templates';
import { checkRateLimit, generationRateLimit } from '@/lib/ratelimit';

export async function POST(request: NextRequest) {
  try {
    const {
      templateName,
      wordContent: rawWordContent,
      placeholders: rawPlaceholders,
      description,
      category, 
      pdfUrl,
      isPublic,
      isPaid,
      price,
      allowFreeDownload,
      engine: rawEngine,
      fields: rawFields,
    } = await request.json();

    if (!templateName || !rawWordContent) {
      return NextResponse.json(
        { success: false, error: 'Template name and content are required' },
        { status: 400 }
      );
    }

    // Get current user from session
    const session = await getCurrentUser();
    if (!session || !session.email) {
      return NextResponse.json(
        { success: false, error: 'Authentication required' },
        { status: 401 }
      );
    }

    // Each save downloads, parses and re-uploads a file
    const limited = await checkRateLimit(generationRateLimit, `template-create:${session.email.toLowerCase()}`);
    if (limited) return limited;

    await connectDB();

    // Get user details
    const user = await User.findOne({ email: session.email.toLowerCase() });
    if (!user) {
      return NextResponse.json(
        { success: false, error: 'User not found' },
        { status: 404 }
      );
    }

    // Check if user has payout info for paid templates
    const hasPayoutInfo = !!(user.upiId || user.bankDetails?.accountNumber);
    
    // Validate and sanitize monetization fields
    const safeIsPaid = !!isPaid && hasPayoutInfo && (price ?? 0) > 0;
    const safePrice = safeIsPaid ? Math.max(0, Number(price) || 0) : 0;
    const safeAllowFreeDownload = allowFreeDownload === false ? false : true;
    const safeIsPublic = !!isPublic;

    // If user tried to set isPaid but doesn't have payout info, return error
    if (isPaid && !hasPayoutInfo) {
      return NextResponse.json(
        { success: false, error: 'Please set up payout settings before creating a paid template' },
        { status: 400 }
      );
    }

    // If isPaid but price is invalid
    if (isPaid && (price ?? 0) <= 0) {
      return NextResponse.json(
        { success: false, error: 'Please enter a valid price greater than 0 for a paid template' },
        { status: 400 }
      );
    }

    if (typeof templateName !== 'string' || !templateName.trim() || templateName.length > 100) {
      return NextResponse.json({ success: false, error: 'Give the template a name of up to 100 characters.' }, { status: 400 });
    }
    if (category !== undefined && !TEMPLATE_CATEGORIES.some((c) => c.value === category)) {
      return NextResponse.json({ success: false, error: 'Choose a valid category.' }, { status: 400 });
    }
    // From ₹1 (less rounds to 0 paise and cannot be charged) to ₹10,000
    if (isPaid && (!Number.isFinite(Number(price)) || Number(price) < 1 || Number(price) > 10000)) {
      return NextResponse.json({ success: false, error: 'Enter a price from ₹1 to ₹10,000.' }, { status: 400 });
    }

    if (description !== undefined && (typeof description !== 'string' || description.length > 500)) {
      return NextResponse.json({ success: false, error: 'The description can be up to 500 characters.' }, { status: 400 });
    }
    const parsedPlaceholders = rawPlaceholders === undefined || rawPlaceholders === null ? null : placeholdersSchema.safeParse(rawPlaceholders);
    if (parsedPlaceholders && !parsedPlaceholders.success) {
      return NextResponse.json({ success: false, error: 'Field names must be up to 100 characters each, without { or }, and at most 200 fields.' }, { status: 400 });
    }
    const placeholders = parsedPlaceholders?.data;
    const parsedEngine = rawEngine === undefined || rawEngine === null ? null : engineSchema.safeParse(rawEngine);
    if (parsedEngine && !parsedEngine.success) {
      return NextResponse.json({ success: false, error: 'Choose Standard or Advanced.' }, { status: 400 });
    }
    const parsedFields = rawFields === undefined || rawFields === null ? null : templateFieldsSchema.safeParse(rawFields);
    if (parsedFields && !parsedFields.success) {
      return NextResponse.json({ success: false, error: `The fields are not in the expected format: ${parsedFields.error.issues[0]?.message ?? ''}`.trim() }, { status: 400 });
    }
    let engine: TemplateEngineName = parsedEngine?.data ?? 'classic';
    let fields: TemplateField[] | undefined = parsedFields?.data;
    const parsedContent = wordContentSchema.safeParse(rawWordContent);
    if (!parsedContent.success) {
      return NextResponse.json({ success: false, error: 'The template content is not in the expected format.' }, { status: 400 });
    }
    const wordContent = parsedContent.data;
    if (pdfUrl !== undefined && pdfUrl !== null && pdfUrl !== '' && !isTrustedFileUrl(pdfUrl)) {
      return NextResponse.json({ success: false, error: 'Upload the Word file again, then save.' }, { status: 400 });
    }

    // Generate unique template ID
    const templateId = uuidv4();

    let wordUrl: string | undefined;
    let finalPlaceholders: string[] | undefined;
    let formSchema: any[] | undefined;

    // Check if pdfUrl (uploaded DOCX) is provided
    if (pdfUrl) {
      console.log('📄 Using uploaded Word file directly...');
      
      try {
        // Download DOCX from pdfUrl
        // Only our own storage (the file was uploaded through /api/upload-raw-file)
        const { buffer: docxBuffer } = await fetchTrustedFile(pdfUrl, { maxBytes: TEMPLATE_MAX_BYTES });
        console.log(`✅ DOCX downloaded: ${docxBuffer.length} bytes`);
        const notDocx = notDocxReason(docxBuffer);
        if (notDocx) return NextResponse.json({ success: false, error: notDocx }, { status: 400 });
        // Also proves the file is a Word document, and that its tags fit the engine (it throws otherwise)
        const fromFile = await (async () => {
          if (!parsedEngine) engine = detectEngine(docxBuffer);
          return extractFields(engine, docxBuffer);
        })().catch((e: unknown) => (e instanceof DocxFileError ? e : null));
        if (!fromFile || fromFile instanceof DocxFileError) {
          return NextResponse.json(
            { success: false, error: fromFile?.message ?? 'That file is not a valid .docx document', ...(fromFile instanceof TemplateSyntaxError ? { problems: fromFile.problems } : {}) },
            { status: 400 }
          );
        }
        // The creator's edited field list wins; then names chosen on the page; then what the file holds
        if (!fields) {
          fields = placeholders && placeholders.length > 0 ? placeholders.map((name) => fromFile.find((f) => f.name === name) ?? textField(name)) : fromFile;
        }
        const extractedPlaceholders = fields.map((f) => f.name);
        // Upload DOCX directly to storage (no generation)
        console.log('☁️ Uploading original DOCX file to storage...');
        wordUrl = await uploadFile(
          docxBuffer,
          `templates/word/${templateId}`,
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        );
        console.log('✅ Original DOCX file uploaded to cloud storage:', wordUrl);

        formSchema = formSchemaOf(fields);
        console.log(`[CREATE] FormSchema array (${formSchema.length} fields):`, formSchema.map(f => ({ key: f.key, label: f.label })));
        console.log(`[CREATE] FormSchema keys array:`, formSchema.map(f => f.key));

        // Use placeholders (from frontend or extracted)
        finalPlaceholders = extractedPlaceholders;

      } catch (error) {
        // Saving a generated (empty) document instead would look like success but lose the upload
        if (error instanceof FileFetchError) {
          return NextResponse.json({ success: false, error: error.message }, { status: error.status });
        }
        throw error;
      }
    }

    // No uploaded file: generate the document from wordContent
    if (!wordUrl || !finalPlaceholders || !formSchema) {
      console.log('📄 Creating Word document from template content...');

      // Create Word document from the structured content
      const doc = new Document({
        sections: [{
          properties: {},
          children: [
            // Add paragraphs
            ...wordContent.paragraphs.map((p) => {
              if (p.style === 'heading') {
                return new Paragraph({
                  children: [new TextRun({
                    text: p.text,
                    bold: true,
                    size: p.level === 1 ? 32 : p.level === 2 ? 28 : 24
                  })]
                });
              } else {
                return new Paragraph({
                  children: [new TextRun({
                    text: p.text,
                    size: 20,
                    color: p.isPlaceholder ? "FF0000" : undefined,
                    bold: p.isPlaceholder ? true : undefined
                  })]
                });
              }
            }),
            
            // Add tables
            ...wordContent.tables.map((table) => {
              return new Table({
                width: {
                  size: 100,
                  type: WidthType.PERCENTAGE,
                },
                rows: [
                  // Header row
                  new TableRow({
                    children: table.headers.map((header: string) =>
                      new TableCell({
                        children: [new Paragraph({
                          children: [new TextRun({
                            text: header,
                            bold: true
                          })]
                        })]
                      })
                    )
                  }),
                  // Data rows
                  ...table.rows.map((row: string[]) =>
                    new TableRow({
                      children: row.map((cell: string) =>
                        new TableCell({
                          children: [new Paragraph({
                            children: [new TextRun({
                              text: cell,
                              color: cell.includes('@') ? "FF0000" : undefined,
                              bold: cell.includes('@') ? true : undefined
                            })]
                          })]
                        })
                      )
                    })
                  )
                ]
              });
            })
          ]
        }]
      });

      // Generate Word document buffer
      const wordBuffer = await Packer.toBuffer(doc);
      
      console.log('✅ Word document created, size:', wordBuffer.length, 'bytes');

      // Upload Word document to storage
      wordUrl = await uploadFile(
        wordBuffer,
        `templates/word/${templateId}`,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );

      console.log('✅ Word document uploaded to cloud storage:', wordUrl);

      // Use placeholders from request or empty array
      finalPlaceholders = placeholders || [];
      engine = 'classic';
      fields = finalPlaceholders.map(textField);
      
      // Generate formSchema from placeholders if provided
      if (finalPlaceholders && finalPlaceholders.length > 0) {
        const schemaObject = generateFormSchema(finalPlaceholders);
        formSchema = Object.entries(schemaObject).map(([key, value]) => ({
          key,
          ...value,
          defaultPlaceholder: value.defaultPlaceholder || value.placeholder || `Enter ${key}`
        }));
      } else {
        formSchema = [];
      }
    }

    // Ensure all variables are defined
    if (!wordUrl) {
      throw new Error('Failed to create or upload Word document');
    }
    if (!finalPlaceholders) {
      finalPlaceholders = [];
    }
    if (!formSchema) {
      formSchema = [];
    }

    // Create new dynamic template with user context and monetization
    console.log(`[CREATE] Saving to database: placeholders=[${finalPlaceholders?.length || 0}], formSchema=[${formSchema?.length || 0}]`);
    console.log(`[CREATE] Placeholders to save:`, finalPlaceholders);
    console.log(`[CREATE] FormSchema keys to save:`, formSchema?.map(f => f.key) || []);
    
    const template = new DynamicTemplate({
      id: templateId,
      name: templateName.trim(),
      description: description || 'Dynamic template',
      ...(category ? { category } : {}), // legacy clients only
      // Stored only when it is our own file (it is downloaded again later)
      pdfUrl: isTrustedFileUrl(pdfUrl) ? pdfUrl : '',
      wordUrl: wordUrl,
      wordContent: wordContent, // Keep JSON structure for backward compatibility
      placeholders: finalPlaceholders || [],
      formSchema: formSchema || [],
      engine,
      fields: fields ?? finalPlaceholders.map(textField),
      currentVersion: 1,
      createdBy: user.email, // Backward compatible
      createdByUserId: user._id,
      createdByEmail: user.email,
      createdByName: user.name,
      isPublic: safeIsPublic,
      createdByType: 'user',
      // Monetization fields
      isPaid: safeIsPaid,
      price: safePrice,
      allowFreeDownload: safeAllowFreeDownload,
      creatorPayoutMethod: user.upiId ? 'upi' : (user.bankDetails?.accountNumber ? 'bank' : undefined),
      creatorUpiId: user.upiId,
      creatorBankDetails: user.bankDetails,
    });

    await template.save();
    await recordFirstVersion(template);

    // Verify what was actually saved
    const savedTemplate = await DynamicTemplate.findOne({ id: templateId });
    console.log(`[CREATE] ✅ Template saved to database: ${templateId}`);
    console.log(`[CREATE] Verified saved placeholders:`, savedTemplate?.placeholders);
    console.log(`[CREATE] Verified saved formSchema count:`, savedTemplate?.formSchema?.length || 0);
    console.log(`[CREATE] Verified saved formSchema keys:`, savedTemplate?.formSchema?.map((f: any) => f.key) || []);

    // Card preview (page 1, watermarked) after the response, so saving isn't slowed down
    schedulePreview(templateId);
    return NextResponse.json({
      success: true,
      templateId: templateId,
      wordUrl: wordUrl,
      message: 'Template saved successfully with Word file in cloud storage'
    });

  } catch (error) {
    console.error('Error saving template:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to save template' },
      { status: 500 }
    );
  }
}

