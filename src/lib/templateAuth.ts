import { getServerSession } from 'next-auth';
import { isAdminEmail } from '@/lib/authz';
import { authOptions } from './auth';
import connectDB from './mongodb';
import DynamicTemplate from '@/models/DynamicTemplate';
import User from '@/models/User';

export interface TemplateOwnerFields {
  isPublic?: boolean;
  createdBy?: string | null;
  createdByUserId?: unknown;
  createdByEmail?: string | null;
}

/** Fields to select for isTemplateCreator / canUseTemplate. */
export const TEMPLATE_OWNER_FIELDS = 'isPublic createdBy createdByUserId createdByEmail';

/**
 * True when `user` made the template: same user id, or the same email in
 * createdByEmail / createdBy (case-insensitive). No database access.
 */
export function isTemplateCreator(template: TemplateOwnerFields, user: { id?: string | null; email?: string | null } | null | undefined): boolean {
  if (!user) return false;
  if (user.id && template.createdByUserId && String(template.createdByUserId) === user.id) return true;
  const email = user.email?.trim().toLowerCase();
  if (!email) return false;
  return [template.createdByEmail, template.createdBy].some((e) => typeof e === 'string' && e.trim().toLowerCase() === email);
}

/**
 * Who may fill or buy a template: anyone for a public one, only the creator or an
 * admin for a private one (same rule as canViewTemplate, without database access).
 */
export function canUseTemplate(template: TemplateOwnerFields, user: { id?: string | null; email?: string | null } | null | undefined, isAdmin: boolean): boolean {
  return Boolean(template.isPublic) || isAdmin || isTemplateCreator(template, user);
}

/**
 * Check if a user owns a template
 */
export async function checkTemplateOwnership(templateId: string, userId: string): Promise<boolean> {
  try {
    await connectDB();
    const template = await DynamicTemplate.findOne({ id: templateId });
    
    if (!template) {
      return false;
    }

    // Get user to check email
    const user = await User.findById(userId);
    if (!user) {
      return false;
    }

    // Check if createdByUserId matches
    if (template.createdByUserId && template.createdByUserId.toString() === userId) {
      return true;
    }

    // Fallback: check by email
    if (template.createdByEmail && template.createdByEmail.toLowerCase() === user.email.toLowerCase()) {
      return true;
    }

    return false;
  } catch (error) {
    console.error('Error checking template ownership:', error);
    return false;
  }
}

/**
 * Check if a user can edit a template
 */
export async function canEditTemplate(templateId: string, userId: string | null, isAdmin: boolean = false): Promise<boolean> {
  if (!userId) {
    return false;
  }

  // Admins can edit any template
  if (isAdmin) {
    return true;
  }

  // Users can only edit their own templates
  return await checkTemplateOwnership(templateId, userId);
}

/**
 * Check if a user can delete a template
 */
export async function canDeleteTemplate(templateId: string, userId: string | null, isAdmin: boolean = false): Promise<boolean> {
  if (!userId) {
    return false;
  }

  // Admins can delete any template
  if (isAdmin) {
    return true;
  }

  // Users can only delete their own templates
  return await checkTemplateOwnership(templateId, userId);
}

/**
 * Check if a user can view a template
 */
export async function canViewTemplate(templateId: string, userId: string | null, isAdmin: boolean = false): Promise<boolean> {
  try {
    await connectDB();
    const template = await DynamicTemplate.findOne({ id: templateId });
    
    if (!template) {
      return false;
    }

    // Public templates can be viewed by anyone; admins can view all
    if (template.isPublic || isAdmin) {
      return true;
    }

    // If not public, only the owner can view
    if (!userId) {
      return false;
    }

    return await checkTemplateOwnership(templateId, userId);
  } catch (error) {
    console.error('Error checking template view permission:', error);
    return false;
  }
}

/**
 * Get current user session
 */
export async function getCurrentUser() {
  const session = await getServerSession(authOptions);
  return session?.user || null;
}

/**
 * Check if current user is admin
 */
export async function isAdminUser(): Promise<boolean> {
  try {
    const user = await getCurrentUser();
    if (!user?.email) {
      return false;
    }

    await connectDB();
    const userDoc = await User.findOne({ email: user.email.toLowerCase() });
    
    if (!userDoc) {
      return false;
    }

    // Check if user has admin role OR is the specific admin email
    return userDoc.role === 'admin' || isAdminEmail(user.email);
  } catch (error) {
    console.error('Error checking admin status:', error);
    return false;
  }
}

