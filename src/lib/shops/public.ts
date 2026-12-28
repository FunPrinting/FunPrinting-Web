import 'server-only';
import connectDB from '@/lib/mongodb';
import Partner from '@/models/Partner';
import Shop, { type IShop } from '@/models/Shop';
import { catalogForShop, type CatalogPartner, type CatalogProduct } from '@/lib/catalog';
import { normaliseShopCode } from '@/lib/shops/code';

/** A shop as anyone with its QR link may see it (GET /api/shops/[code], /s/[code]). No private fields. */
export interface PublicShop {
  id: string;
  code: string;
  name: string;
  address: { street?: string; city?: string; state?: string; zipCode?: string };
  location: { type: 'Point'; coordinates: [number, number] } | null;
  openHours: string | null;
  partnerId: string;
  businessName: string;
}

/** The shop with this code and its products, or null if unknown, deactivated, or its partner is not active. */
export async function getPublicShop(rawCode: string): Promise<{ shop: PublicShop; products: CatalogProduct[] } | null> {
  const code = normaliseShopCode(rawCode);
  if (!code) return null;
  await connectDB();
  const shop = await Shop.findOne({ code, isActive: true }).select('partnerId name code address location openHours services').lean<IShop | null>();
  if (!shop || !/^[0-9a-fA-F]{24}$/.test(shop.partnerId)) return null;
  const partner = await Partner.findOne({ _id: shop.partnerId, isActive: true })
    .select('businessName servicesOffered pricing supportedPrinters')
    .lean<(CatalogPartner & { businessName: string }) | null>();
  if (!partner) return null;
  const a = shop.address ?? {};
  return {
    shop: {
      id: String(shop._id),
      code: shop.code,
      name: shop.name,
      address: { street: a.street, city: a.city, state: a.state, zipCode: a.zipCode },
      location: shop.location?.coordinates?.length === 2 ? { type: 'Point', coordinates: [shop.location.coordinates[0], shop.location.coordinates[1]] } : null,
      openHours: shop.openHours ?? null,
      partnerId: shop.partnerId,
      businessName: partner.businessName,
    },
    products: catalogForShop(partner, shop),
  };
}
