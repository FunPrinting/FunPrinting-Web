import 'server-only';
import connectDB from '@/lib/mongodb';
import Partner from '@/models/Partner';
import Shop, { createShopWithCode, type IShop } from '@/models/Shop';
import { effectiveShopServices, type CatalogPartner } from '@/lib/catalog';
import { firstShopFromPartner, type PartnerForFirstShop } from '@/lib/shops/firstShop';
import { shopUrl } from '@/lib/shops/links';
import { logger } from '@/lib/logger';

/**
 * Shops of partners (src/models/Shop.ts).
 *
 * Lazy fallback: until scripts/migrate-partner-shops.ts has run, a partner may have no
 * shop. The first time one is needed, shop 1 is created from the partner profile, the
 * same way the migration does (firstShopFromPartner). A unique index allows only one
 * such shop per partner, so concurrent requests can't create two.
 */

async function createFirstShop(partner: PartnerForFirstShop): Promise<IShop | null> {
  try {
    const shop = await createShopWithCode(firstShopFromPartner(partner));
    logger.info({ partnerId: String(partner._id), shopId: String(shop._id), code: shop.code }, 'created shop 1 for partner');
    return shop;
  } catch (error) {
    // Another request created it first
    if ((error as { code?: number }).code === 11000) return null;
    throw error;
  }
}

/**
 * The partner's shops (active ones unless includeInactive), oldest first. Creates shop 1
 * if the partner has no shop at all. Pass `partner` when it is already loaded.
 */
export async function getShopsForPartner(
  partnerId: string,
  { partner, includeInactive = false }: { partner?: PartnerForFirstShop | null; includeInactive?: boolean } = {}
): Promise<IShop[]> {
  await connectDB();
  const filter = includeInactive ? { partnerId } : { partnerId, isActive: true };
  const shops = await Shop.find(filter).sort({ createdAt: 1, _id: 1 }).lean<IShop[]>();
  if (shops.length) return shops;
  // Another request may have just created shop 1 between the find and this check: read again
  // rather than return the empty list from before it existed
  if (!includeInactive && (await Shop.exists({ partnerId }))) return Shop.find(filter).sort({ createdAt: 1, _id: 1 }).lean<IShop[]>();
  const p = partner ?? (await Partner.findById(partnerId).select('businessName location address phoneNumbers').lean<PartnerForFirstShop | null>());
  if (!p) return [];
  await createFirstShop(p);
  return Shop.find(filter).sort({ createdAt: 1, _id: 1 }).lean<IShop[]>();
}

/** Active shops of many partners at once (nearby search), creating shop 1 where missing. */
export async function getShopsForPartners(partners: PartnerForFirstShop[]): Promise<Map<string, IShop[]>> {
  await connectDB();
  const ids = partners.map((p) => String(p._id));
  const load = () => Shop.find({ partnerId: { $in: ids } }).sort({ createdAt: 1, _id: 1 }).lean<IShop[]>();
  let all = await load();
  const has = new Set(all.map((s) => s.partnerId));
  const missing = partners.filter((p) => !has.has(String(p._id)));
  if (missing.length) {
    await Promise.all(missing.map((p) => createFirstShop(p)));
    all = await load();
  }
  const out = new Map<string, IShop[]>(ids.map((id) => [id, []]));
  for (const s of all) if (s.isActive) out.get(s.partnerId)?.push(s);
  return out;
}

/** An active shop of this partner, or null. */
export async function findActiveShop(partnerId: string, shopId: string): Promise<IShop | null> {
  if (!/^[0-9a-fA-F]{24}$/.test(shopId)) return null;
  await connectDB();
  return Shop.findOne({ _id: shopId, partnerId, isActive: true }).lean<IShop | null>();
}

/** A shop as the partner's own apps and dashboard see it (GET /api/partner/shops). */
export function partnerShopView(shop: IShop, partner: CatalogPartner) {
  return {
    _id: String(shop._id),
    name: shop.name,
    code: shop.code,
    address: shop.address ?? {},
    location: shop.location ?? null,
    phone: shop.phone ?? null,
    openHours: shop.openHours ?? null,
    isActive: shop.isActive,
    services: shop.services ?? {},
    effectiveServices: effectiveShopServices(partner, shop),
    qrUrl: shopUrl(shop.code),
  };
}

export type PartnerShopView = ReturnType<typeof partnerShopView>;
