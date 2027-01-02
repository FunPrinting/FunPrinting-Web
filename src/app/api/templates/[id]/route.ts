import { NextRequest, NextResponse } from 'next/server';
import connectDB from '@/lib/mongodb';
import DynamicTemplate from '@/models/DynamicTemplate';
import User from '@/models/User';
import { getCustomerUser } from '@/lib/authz';
import { getCurrentUser, canViewTemplate, canEditTemplate, canDeleteTemplate, isAdminUser } from '@/lib/templateAuth';
import { generateFormSchema } from '@/lib/docxProcessor';
import { TEMPLATE_CATEGORIES } from '@/lib/templates';
import { formSchemaSchema, placeholdersSchema } from '@/lib/documents/templates';

// GET: Get template details (if public or owned by user)
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const session = await getCustomerUser(request); // web session or customer app token
    
    // Get user ID from database
    let userId: string | null = null;
    if (session?.email) {
      await connectDB();
      const user = await User.findOne({ email: session.email.toLowerCase() });
      userId = user?._id?.toString() || null;
    }

    await connectDB();
    
    const template = await DynamicTemplate.findOne({ id });
    
    if (!template) {
      return NextResponse.json(
        { success: false, error: 'Template not found' },
        { status: 404 }
      );
    }

    const isAdmin = userId ? await isAdminUser() : false;
    const canView = await canViewTemplate(id, userId, isAdmin);
    if (!canView) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: You do not have permission to view this template' },
        { status: 403 }
      );
    }

    // The Word file is the paid product: only its owner (or an admin) gets the URL
    const canEdit = userId ? await canEditTemplate(id, userId, isAdmin) : false;
    // Generate form schema from placeholders
    const formSchema = template.formSchema?.length
      ? template.formSchema
      : Object.entries(generateFormSchema(template.placeholders)).map(([key, value]) => ({ key, ...value }));

    return NextResponse.json({
      success: true,
      template: {
        id: template.id,
        _id: template._id.toString(),
        name: template.name,
        description: template.description,
        category: template.category,
        // pdfUrl is the creator's original upload (the same .docx as wordUrl), so it is owner-only too
        ...(canEdit ? { pdfUrl: template.pdfUrl, wordUrl: template.wordUrl, createdByEmail: template.createdByEmail } : {}),
        placeholders: template.placeholders,
        formSchema,
        isPublic: template.isPublic,
        // Watermarked page-1 image (public: it is not the product)
        previewUrl: template.previewUrl || null,
        createdByType: template.createdByType,
        createdByName: template.createdByName,
        isPaid: template.isPaid || false,
        price: template.price || 0,
        allowFreeDownload: template.allowFreeDownload !== false,
        // The creator (or an admin) uses the template free, without the payment step
        isOwner: canEdit,
        createdAt: template.createdAt,
        updatedAt: template.updatedAt
      }
    });

  } catch (error) {
    console.error('Error fetching template:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch template' },
      { status: 500 }
    );
  }
}

// PUT: Update template (only if owned by user)
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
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

    const userId = user._id.toString();
    const isAdmin = await isAdminUser();

    // Check if user can edit this template
    const canEdit = await canEditTemplate(id, userId, isAdmin);
    if (!canEdit) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: You do not have permission to edit this template' },
        { status: 403 }
      );
    }

    const body = await request.json();
    const { name, description, category, placeholders, formSchema, isPublic, isPaid, price, allowFreeDownload } = body;


    await connectDB();
    
    const template = await DynamicTemplate.findOne({ id });
    
    if (!template) {
      return NextResponse.json(
        { success: false, error: 'Template not found' },
        { status: 404 }
      );
    }

    // Validate before changing anything
    if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 100)) {
      return NextResponse.json({ success: false, error: 'Give the template a name of up to 100 characters.' }, { status: 400 });
    }
    if (description !== undefined && (typeof description !== 'string' || description.length > 500)) {
      return NextResponse.json({ success: false, error: 'The description can be up to 500 characters.' }, { status: 400 });
    }
    if (category !== undefined && !TEMPLATE_CATEGORIES.some((c) => c.value === category)) {
      return NextResponse.json({ success: false, error: 'Choose a valid category.' }, { status: 400 });
    }
    const parsedPlaceholders = placeholders === undefined ? null : placeholdersSchema.safeParse(placeholders);
    const parsedFormSchema = formSchema === undefined ? null : formSchemaSchema.safeParse(formSchema);
    if ((parsedPlaceholders && !parsedPlaceholders.success) || (parsedFormSchema && !parsedFormSchema.success)) {
      return NextResponse.json({ success: false, error: 'The fields are not in the expected format.' }, { status: 400 });
    }
    // Price rules apply only when the request changes the price or paid flag,
    // so an admin can still toggle visibility on an old template with odd data
    const changesMoney = isPaid !== undefined || price !== undefined;
    const nextPrice = price === undefined ? template.price || 0 : Number(price);
    const nextPaid = isPaid === undefined ? !!template.isPaid : !!isPaid;
    if (changesMoney) {
      if (!Number.isFinite(nextPrice) || nextPrice < 0 || nextPrice > 10000) {
        return NextResponse.json({ success: false, error: 'The price can be at most ₹10,000.' }, { status: 400 });
      }
      // ₹1 is the smallest amount that can be charged (less rounds to 0 paise)
      if (nextPaid && nextPrice < 1) {
        return NextResponse.json({ success: false, error: 'Paid templates need a price of at least ₹1' }, { status: 400 });
      }
      // Switching to paid needs somewhere to send the creator's money
      if (nextPaid && !template.isPaid) {
        const creator = template.createdByUserId
          ? await User.findById(template.createdByUserId).select('upiId bankDetails')
          : await User.findOne({ email: String(template.createdByEmail || '').toLowerCase() }).select('upiId bankDetails');
        if (!(creator?.upiId || creator?.bankDetails?.accountNumber)) {
          const whose = creator && String(creator._id) === userId ? 'your' : 'the creator’s';
          return NextResponse.json({ success: false, error: `Set up ${whose} payout details before making this template paid` }, { status: 400 });
        }
      }
    }

    if (name !== undefined) template.name = name.trim();
    if (description !== undefined) template.description = description.trim();
    if (category !== undefined) template.category = category;
    if (parsedPlaceholders?.success) template.placeholders = parsedPlaceholders.data;
    if (parsedFormSchema?.success) template.formSchema = parsedFormSchema.data;
    if (isPublic !== undefined) template.isPublic = !!isPublic;
    if (changesMoney) {
      template.isPaid = nextPaid;
      template.price = nextPaid ? nextPrice : 0;
    }
    if (allowFreeDownload !== undefined) template.allowFreeDownload = allowFreeDownload !== false;

    await template.save();


    return NextResponse.json({
      success: true,
      message: 'Template updated successfully',
      template: {
        id: template.id,
        name: template.name,
        description: template.description,
        category: template.category,
        placeholders: template.placeholders,
        formSchema: template.formSchema,
        updatedAt: template.updatedAt
      }
    });

  } catch (error) {
    console.error('Error updating template:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to update template' },
      { status: 500 }
    );
  }
}

// DELETE: Delete template (only if owned by user)
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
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

    const userId = user._id.toString();
    const isAdmin = await isAdminUser();

    // Check if user can delete this template
    const canDelete = await canDeleteTemplate(id, userId, isAdmin);
    if (!canDelete) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: You do not have permission to delete this template' },
        { status: 403 }
      );
    }

    await connectDB();
    
    const template = await DynamicTemplate.findOne({ id });
    
    if (!template) {
      return NextResponse.json(
        { success: false, error: 'Template not found' },
        { status: 404 }
      );
    }

    await DynamicTemplate.deleteOne({ id });

    return NextResponse.json({
      success: true,
      message: 'Template deleted successfully'
    });

  } catch (error) {
    console.error('Error deleting template:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to delete template' },
      { status: 500 }
    );
  }
}
