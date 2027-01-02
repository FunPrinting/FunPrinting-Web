import 'server-only';
import { NextResponse } from 'next/server';
import { getSessionUser, isAdminSession } from '@/lib/authz';
import { canUseTemplate, isTemplateCreator, TEMPLATE_OWNER_FIELDS, type TemplateOwnerFields } from '@/lib/templateAuth';
import connectDB from '@/lib/mongodb';
import DynamicTemplate from '@/models/DynamicTemplate';
import Payment from '@/models/Payment';

/** Documents a buyer may generate per paid template purchase (covers retries). */
export const MAX_GENERATIONS_PER_PURCHASE = 5;

export type TemplateAccess =
  | { paid: false; formData: Record<string, unknown> }
  | { paid: true; formData: Record<string, unknown>; referenceId: string; versionN?: number };

/**
 * Gate for every route that generates a document from a template.
 *
 * Private templates: only the creator or an admin; anyone else gets 404.
 * The creator (or an admin): free, no purchase needed, so no creator earning either.
 * Free templates: returns the caller's form data unchanged.
 * Paid templates: requires a signed-in user with a paid purchase of this template
 * (`paymentRef`), counts one generation against it, and returns the form data
 * stored at checkout, so a purchase can't be reused for different content.
 * Returns a 401/402 response when access is denied.
 *
 * `user`: the caller resolved by requireUser (web session or customer app token). When
 * omitted, the NextAuth session is read.
 */
export async function checkTemplateAccess(
  templateId: unknown,
  formData: unknown,
  paymentRef: unknown,
  user?: { id?: string | null; email?: string | null; role?: string | null; authMethod?: string } | null
): Promise<TemplateAccess | NextResponse> {
  const data = formData && typeof formData === 'object' && !Array.isArray(formData) ? (formData as Record<string, unknown>) : {};
  if (typeof templateId !== 'string' || !templateId) return { paid: false, formData: data };

  await connectDB();
  const meta = await DynamicTemplate.findOne({ id: templateId })
    .select(`isPaid price ${TEMPLATE_OWNER_FIELDS}`)
    .lean<({ isPaid?: boolean; price?: number } & TemplateOwnerFields) | null>();
  // Unknown template: the caller's own lookup answers 404
  if (!meta) return { paid: false, formData: data };
  const caller = user !== undefined ? user : await getSessionUser();
  const isAdmin = isAdminSession(caller);
  if (!canUseTemplate(meta, caller, isAdmin)) {
    // Don't reveal that a private template exists
    return NextResponse.json({ success: false, error: 'Template not found' }, { status: 404 });
  }
  // Creators use their own templates free (admins too)
  if (isAdmin || isTemplateCreator(meta, caller)) return { paid: false, formData: data };
  if (!meta.isPaid || !(meta.price && meta.price > 0)) return { paid: false, formData: data };
  const email = caller?.email?.toLowerCase();
  if (!email) {
    return NextResponse.json({ success: false, error: 'Please sign in to use this template.', code: 'auth_required' }, { status: 401 });
  }
  const purchase =
    typeof paymentRef === 'string' && paymentRef
      ? await Payment.findOneAndUpdate(
          {
            referenceId: paymentRef,
            purpose: 'template',
            templateId,
            userEmail: email,
            // A partial refund (for example a goodwill credit) keeps access
            status: { $in: ['paid', 'partially_refunded'] },
            'template.generationCount': { $lt: MAX_GENERATIONS_PER_PURCHASE },
          },
          { $inc: { 'template.generationCount': 1 } },
          { returnDocument: 'after' }
        ).lean<{ referenceId: string; template?: { formData?: Record<string, unknown>; versionN?: number } } | null>()
      : null;
  if (!purchase) {
    return NextResponse.json({ success: false, error: 'Payment is required for this template.', code: 'payment_required' }, { status: 402 });
  }
  // versionN: the template version bought (missing on purchases from before versions: current)
  return { paid: true, formData: purchase.template?.formData ?? data, referenceId: purchase.referenceId, versionN: purchase.template?.versionN };
}

/** Gives back the generation counted by checkTemplateAccess when making the document failed. */
export async function releaseTemplateGeneration(access: TemplateAccess): Promise<void> {
  if (!access.paid) return;
  await connectDB();
  await Payment.updateOne(
    { referenceId: access.referenceId, 'template.generationCount': { $gt: 0 } },
    { $inc: { 'template.generationCount': -1 } }
  );
}
