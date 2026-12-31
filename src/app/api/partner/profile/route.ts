import { NextRequest, NextResponse, after } from 'next/server';
import { z } from 'zod';
import { resolvePartnerRequest } from '@/lib/authz';
import { ensureCourierPickup } from '@/lib/delivery/options';
import { scheduleSlotsArraySchema } from '@/lib/scheduling';
import { partnerCodSchema } from '@/lib/cod';
import { defaultServicesOffered } from '@/lib/catalog';
import { firstIssue, mergeServicesOffered, partnerPricingSchema, pricingUpdates, servicesOfferedSchema } from '@/lib/partnerCatalogSettings';
import Partner from '@/models/Partner';
import { payoutRequiredFor } from '@/lib/payouts/service';

const partnerAiSchema = z.object({
  enabled: z.boolean(),
  faqNotes: z.string().trim().max(1500).default(''),
  autoPauseMinutes: z.number().int().min(5).max(240).default(45),
});

/** Home delivery settings a shop controls (docs/DELIVERY.md). */
const deliverySettings = z.object({
  courier: z.object({ enabled: z.boolean() }).optional(),
  self: z
    .object({
      enabled: z.boolean(),
      radiusKm: z.number().min(0.5, 'Delivery radius must be at least 0.5 km').max(25, 'Delivery radius can be at most 25 km').optional(),
      fee: z.number().int('Use a whole-rupee fee').min(0).max(1000, 'Delivery fee can be at most ₹1,000').optional(),
      etaMinutes: z.number().int().min(15).max(24 * 60).optional(),
    })
    .optional(),
});

// GET Partner Profile
export async function GET(request: NextRequest) {
  try {
    const resolved = await resolvePartnerRequest(request, { allowMissing: true, allowInactive: true });
    if (resolved instanceof NextResponse) return resolved;

    const { partner, role } = resolved;
    if (!partner) {
      return NextResponse.json({ success: true, partner: null });
    }
    // role: 'owner' | 'member' (docs/PARTNER_TEAM.md); the apps hide owner-only settings
    return NextResponse.json({ success: true, partner, role });
  } catch (error) {
    console.error('Error fetching partner profile:', error);
    return NextResponse.json({ success: false, error: 'Failed to fetch profile' }, { status: 500 });
  }
}

// CREATE / UPDATE Partner Profile
export async function POST(request: NextRequest) {
  try {
    const resolved = await resolvePartnerRequest(request, { allowMissing: true, allowInactive: true });
    if (resolved instanceof NextResponse) return resolved;
    const { userId } = resolved;

    let data;
    try {
      data = await request.json();
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
    }
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      return NextResponse.json({ success: false, error: 'Invalid profile data' }, { status: 400 });
    }

    // Prices and services: known keys only, prices finite and ≥ 0 (src/lib/partnerCatalogSettings.ts)
    let pricingInput;
    if (data.pricing !== undefined) {
      const parsed = partnerPricingSchema.safeParse(data.pricing);
      if (!parsed.success) return NextResponse.json({ success: false, error: firstIssue('pricing', parsed.error) }, { status: 400 });
      pricingInput = parsed.data;
    }
    let servicesInput;
    if (data.servicesOffered !== undefined) {
      const parsed = servicesOfferedSchema.safeParse(data.servicesOffered);
      if (!parsed.success) return NextResponse.json({ success: false, error: firstIssue('servicesOffered', parsed.error) }, { status: 400 });
      servicesInput = parsed.data;
    }

    let partner = resolved.partner;

    if (partner) {
      // Update existing
      const wasOnline = Boolean(partner.isOnline);
      if (data.businessName !== undefined && data.businessName !== partner.businessName) {
        const name = typeof data.businessName === 'string' ? data.businessName.trim().replace(/\s+/g, ' ') : '';
        if (name.length < 2 || name.length > 80) {
          return NextResponse.json({ success: false, code: 'invalid_name', field: 'businessName', error: 'Shop name must be 2 to 80 characters.' }, { status: 400 });
        }
        if (resolved.role !== 'owner') {
          return NextResponse.json({ success: false, code: 'owner_only', error: 'Only the shop owner can rename the shop.' }, { status: 403 });
        }
        const oldName = partner.businessName;
        partner.businessName = name;
        // Shop 1 was named after the business: keep it in step (other shops keep their names)
        const { default: Shop } = await import('@/models/Shop');
        await Shop.updateOne({ partnerId: String(partner._id), autoCreated: true, name: oldName }, { $set: { name } }).catch(() => undefined);
      }
      // razorpayAccountId is never set here: the server sets it from the payout account
      // (POST /api/partner/payout, docs/PAYOUTS.md); admins may override it.

      if (data.location) {
        const moved = JSON.stringify(partner.address ?? {}) !== JSON.stringify(data.address ?? {});
        partner.location = data.location;
        partner.address = data.address;
        // Couriers collect from the address: a new address needs a new pickup registration
        if (moved && partner.delivery?.courier?.pickupName) {
          partner.set('delivery.courier.pickupName', undefined);
          partner.set('delivery.courier.registeredAt', undefined);
        }
      }
      if (data.delivery !== undefined) {
        const parsed = deliverySettings.safeParse(data.delivery);
        if (!parsed.success) {
          return NextResponse.json({ success: false, error: parsed.error.issues[0]?.message || 'Invalid delivery settings' }, { status: 400 });
        }
        const { courier, self } = parsed.data;
        if (courier) partner.set('delivery.courier.enabled', courier.enabled);
        if (self) {
          partner.set('delivery.self.enabled', self.enabled);
          if (self.radiusKm !== undefined) partner.set('delivery.self.radiusKm', self.radiusKm);
          if (self.fee !== undefined) partner.set('delivery.self.fee', self.fee);
          if (self.etaMinutes !== undefined) partner.set('delivery.self.etaMinutes', self.etaMinutes);
        }
      }
      if (servicesInput) {
        partner.servicesOffered = mergeServicesOffered(partner.servicesOffered, servicesInput);
        partner.markModified('servicesOffered');
      }
      if (pricingInput) {
        // Only the prices sent change; the rest keep their saved values
        const current = typeof partner.toObject === 'function' ? partner.toObject().pricing : partner.pricing;
        for (const [path, value] of pricingUpdates(pricingInput, current)) partner.set(`pricing.${path}`, value);
        partner.markModified('pricing.binding');
      }
      if (data.deliveryPoints) {
        partner.deliveryPoints = data.deliveryPoints;
      }
      if (data.scheduleSlots !== undefined) {
        const parsedSlots = scheduleSlotsArraySchema.safeParse(data.scheduleSlots);
        if (!parsedSlots.success) {
          return NextResponse.json(
            { success: false, error: parsedSlots.error.issues[0]?.message || 'Invalid time slots' },
            { status: 400 }
          );
        }
        partner.scheduleSlots = parsedSlots.data;
        partner.markModified('scheduleSlots');
      }

      // Online/offline is the partner's choice, but only once approved.
      // isActive (approval) is set by an admin only and is ignored here.
      if (typeof data.isOnline === 'boolean') partner.isOnline = partner.isActive ? data.isOnline : false;
      if (typeof data.phoneNumbers !== 'undefined') partner.phoneNumbers = data.phoneNumbers;
      // auto: paid orders go straight to the print queue; manual: the shop accepts each one
      if (data.acceptanceMode === 'auto' || data.acceptanceMode === 'manual') partner.acceptanceMode = data.acceptanceMode;
      if (data.cod !== undefined) {
        const parsedCod = partnerCodSchema.safeParse(data.cod);
        if (!parsedCod.success) {
          return NextResponse.json(
            { success: false, error: parsedCod.error.issues[0]?.message || 'Invalid COD settings' },
            { status: 400 }
          );
        }
        partner.cod = parsedCod.data;
        partner.markModified('cod');
      }
      if (data.aiAssistant !== undefined) {
        const parsedAi = partnerAiSchema.safeParse(data.aiAssistant);
        if (!parsedAi.success) {
          return NextResponse.json(
            { success: false, error: parsedAi.error.issues[0]?.message || 'Invalid AI assistant settings' },
            { status: 400 }
          );
        }
        partner.aiAssistant = parsedAi.data;
        partner.markModified('aiAssistant');
      }

      // Customers pay online, so the shop needs a payout account to go online
      // (Cash on Pickup shops are exempt; shops already online are left alone; docs/PAYOUTS.md)
      if (!wasOnline && partner.isOnline && payoutRequiredFor(partner)) {
        return NextResponse.json(
          { success: false, code: 'payout_required', error: 'Add a UPI ID or bank account for payouts before you go online.' },
          { status: 409 }
        );
      }

      await partner.save();
      // Register the shop's courier pickup address in the background once it is needed
      if (partner.isActive && partner.delivery?.courier?.enabled && !partner.delivery.courier.pickupName) {
        const id = String(partner._id);
        after(() => ensureCourierPickup(id).then(() => undefined, (err) => console.error('courier pickup registration failed', err)));
      }
    } else {
      // Create new
      if (!data.businessName || !data.location || !data.address) {
        return NextResponse.json({ success: false, error: 'Missing required fields' }, { status: 400 });
      }

      partner = new Partner({
        userId: userId,
        businessName: data.businessName,
        location: data.location,
        address: data.address,
        // New partners wait for admin approval before they can receive orders,
        // appear in /api/partners/nearby, or get a device token
        isActive: false,
        isOnline: false,
        earnings: { totalRevenue: 0, pendingPayout: 0 },
        servicesOffered: servicesInput ? mergeServicesOffered(defaultServicesOffered(), servicesInput) : defaultServicesOffered(),
        pricing: pricingInput || { perPageBW: 2, perPageColor: 5, binding: { spiral: 30, perfect: 50, staple: 10 } },
        deliveryPoints: data.deliveryPoints || [],
        phoneNumbers: data.phoneNumbers || []
      });

      await partner.save();
      const { sendPartnerApplicationEmail } = await import('@/lib/jobs/emails');
      await sendPartnerApplicationEmail({ businessName: partner.businessName, partnerId: String(partner._id), city: data.address?.city }).catch(() => undefined);
    }

    return NextResponse.json({ success: true, partner });
  } catch (error) {
    console.error('Error saving partner profile:', error);
    return NextResponse.json({ success: false, error: 'Failed to save profile' }, { status: 500 });
  }
}
