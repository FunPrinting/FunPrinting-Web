/**
 * Shop 1 of a partner, built from the partner profile. Used by the migration
 * (scripts/migrate-partner-shops.ts) and by the lazy fallback (getShopsForPartner), so
 * both create the same shop.
 *
 * Services: shop 1 offers exactly the partner's servicesOffered. It stores no switches of
 * its own (Shop.services unset = "same as the partner"), so a service the partner turns
 * on later in the partner app (profile) also appears at shop 1. A copy would freeze
 * shop 1 at today's services. The owner narrows shop 1 later in the Shops section.
 *
 * Dependency-free (no `@/` imports) so the migration runs under plain ts-node.
 */

export interface PartnerForFirstShop {
  _id: unknown;
  businessName?: string;
  location?: { type?: string; coordinates?: unknown };
  address?: { street?: string; city?: string; state?: string; zipCode?: string };
  phoneNumbers?: string[];
}

const validPoint = (loc: PartnerForFirstShop['location']): { type: 'Point'; coordinates: [number, number] } | undefined => {
  const c = loc?.coordinates;
  if (!Array.isArray(c) || c.length !== 2) return undefined;
  const [lng, lat] = c.map(Number);
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 90) return undefined;
  return { type: 'Point', coordinates: [lng, lat] };
};

/** The fields of shop 1 (everything except its code). */
export function firstShopFromPartner(partner: PartnerForFirstShop) {
  const location = validPoint(partner.location);
  const a = partner.address ?? {};
  return {
    partnerId: String(partner._id),
    name: (partner.businessName || 'Shop 1').trim().slice(0, 120) || 'Shop 1',
    ...(location ? { location } : {}),
    address: { street: a.street, city: a.city, state: a.state, zipCode: a.zipCode },
    ...(partner.phoneNumbers?.[0] ? { phone: String(partner.phoneNumbers[0]).slice(0, 30) } : {}),
    isActive: true,
    autoCreated: true,
  };
}
