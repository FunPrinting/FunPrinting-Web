import 'server-only';
import connectDB from '@/lib/mongodb';
import Partner from '@/models/Partner';
import { defaultServicesOffered } from '@/lib/catalog';
import { getShopsForPartner } from '@/lib/shops/service';
import { logger } from '@/lib/logger';
import type { RegisterPartnerInput } from '@/lib/partnerOnboarding/validation';

/**
 * Registers a print shop for a signed-in user (POST /api/partner/register, from the partner
 * app with an onboarding token or from the website dashboard). Creates the Partner waiting
 * for admin approval (isActive false, pendingApproval true) and its shop 1, and emails the
 * admins, like the website application always did.
 *
 * Idempotent per user (Partner.userId is unique): an existing partner is returned with
 * created: false and nothing changes.
 */
export async function registerPartner(userId: string, input: RegisterPartnerInput): Promise<{ partner: { _id: unknown; isActive: boolean; pendingApproval?: boolean }; created: boolean }> {
  await connectDB();
  // Already owns a shop, or works on another shop's team: one shop per account
  const { findPartnerForUser } = await import('@/lib/partnerTeam');
  const existing = (await findPartnerForUser(userId))?.partner;
  if (existing) return { partner: existing, created: false };
  const street = [input.address.line1, input.address.line2].filter(Boolean).join(', ');
  let partner;
  try {
    partner = new Partner({
      userId,
      businessName: input.shopName,
      ownerName: input.ownerName,
      ...(input.location ? { location: { type: 'Point', coordinates: [input.location.lng, input.location.lat] } } : {}),
      address: { street, city: input.address.city, state: input.address.state, zipCode: input.address.pincode },
      phoneNumbers: [input.phone],
      // New partners wait for admin approval before they can receive orders, appear in
      // /api/partners/nearby or go online. pendingApproval lets them sign in to finish setup.
      isActive: false,
      isOnline: false,
      pendingApproval: true,
      earnings: { totalRevenue: 0, pendingPayout: 0 },
      servicesOffered: defaultServicesOffered(),
      deliveryPoints: [],
    });
    // No pin yet: the Partner pre-save hook leaves location out (src/models/Partner.ts)
    await partner.save();
  } catch (error) {
    // Two registrations at once: the other one won
    if ((error as { code?: number }).code === 11000) {
      const again = await Partner.findOne({ userId });
      if (again) return { partner: again, created: false };
    }
    throw error;
  }
  const partnerId = String(partner._id);
  await getShopsForPartner(partnerId, { partner, includeInactive: true });
  logger.info({ partnerId }, 'partner registered (waiting for approval)');
  const { sendPartnerApplicationEmail } = await import('@/lib/jobs/emails');
  await sendPartnerApplicationEmail({ businessName: partner.businessName, partnerId, city: input.address.city }).catch(() => undefined);
  return { partner, created: true };
}
