import { NextResponse } from 'next/server';
import connectDB from '@/lib/mongodb';
import Partner from '@/models/Partner';
import { courierReady } from '@/lib/delivery/options';
import { effectiveShopServices, type ServicesOffered } from '@/lib/catalog';
import { getShopsForPartners } from '@/lib/shops/service';
import type { IShop } from '@/models/Shop';

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Starting prices at a shop (rupees; null where the shop does not offer it). Prices are the partner's. */
function pricingSummary(pricing: any, s: ServicesOffered) {
  const a4 = pricing?.printing?.a4;
  const binding = typeof pricing?.binding === 'number' ? pricing.binding : (['spiral', 'staple', 'perfect'] as const).filter((t) => s.binding.types[t]).map((t) => num(pricing?.binding?.[t])).find((v) => v !== null) ?? null;
  return {
    bwPage: s.printing.enabled && s.printing.supportsBlackAndWhite ? num(a4?.blackAndWhite?.singleSided) ?? num(pricing?.perPageBW) : null,
    colorPage: s.printing.enabled && s.printing.supportsColor ? num(a4?.color?.singleSided) ?? num(pricing?.perPageColor) : null,
    binding: s.binding.enabled ? binding : null,
  };
}

/** A shop meets the order's needs (same filters as the partner query, on the shop's own services). */
function shopMeets(s: ServicesOffered, need: { color: boolean; binding: boolean; a3: boolean }) {
  return (!need.color || s.printing.supportsColor) && (!need.binding || s.binding.enabled) && (!need.a3 || s.printing.maxPaperSize === 'a3');
}

/**
 * GET /api/partners/nearby?lat&lng&color&binding&a3&page&limit
 *
 * → { success, hasLocation, count, partners, shops, deliveryPoints, pagination }
 * - partners: as before (each partner's profile fields, distance, deliveryPoints, delivery),
 *   plus `shops`: that partner's active shops meeting the filters.
 * - shops: every shop of the listed partners, closest first:
 *   { partnerId, shopId, code, name, businessName, address, location, phone, openHours,
 *     distance, services (effective), pricing (partner's), pricingSummary, delivery }
 * - deliveryPoints: the listed partners' active delivery points, with partnerId.
 */

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const lat = searchParams.get('lat');
    const lng = searchParams.get('lng');

    await connectDB();

    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '50');

    // Filters
    const reqColor = searchParams.get('color') === 'true';
    const reqBinding = searchParams.get('binding') === 'true';
    const reqA3 = searchParams.get('a3') === 'true';

    const andFilters: any[] = [];
    if (reqBinding) {
      andFilters.push({ $or: [{ 'servicesOffered.binding': true }, { 'servicesOffered.binding.enabled': true }] });
    }
    if (reqColor) {
      andFilters.push({ $or: [{ 'supportedPrinters.isColor': true }, { 'servicesOffered.printing.supportsColor': true }] });
    }
    if (reqA3) {
      andFilters.push({ $or: [{ 'supportedPrinters.paperSizes': 'A3' }, { 'servicesOffered.printing.maxPaperSize': 'a3' }] });
    }

    const calculateDistance = (lat1: number, lon1: number, lat2: number, lon2: number) => {
      const R = 6371;
      const dLat = (lat2 - lat1) * Math.PI / 180;
      const dLon = (lon2 - lon1) * Math.PI / 180;
      const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
      return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
    };

    const need = { color: reqColor, binding: reqBinding, a3: reqA3 };
    const formatShop = (p: any, shop: IShop, services: ServicesOffered, userLat?: number, userLng?: number) => {
      const sLat = shop.location?.coordinates?.[1];
      const sLng = shop.location?.coordinates?.[0];
      const distance = userLat !== undefined && userLng !== undefined && sLat && sLng ? calculateDistance(userLat, userLng, sLat, sLng) : undefined;
      return {
        partnerId: String(p._id),
        shopId: String(shop._id),
        code: shop.code,
        name: shop.name,
        businessName: p.businessName,
        address: shop.address ?? {},
        location: shop.location ?? null,
        phone: shop.phone ?? null,
        openHours: shop.openHours ?? null,
        distance,
        services,
        pricing: p.pricing,
        pricingSummary: pricingSummary(p.pricing, services),
      };
    };
    const formatPartner = (p: any, userLat?: number, userLng?: number) => {
      const pLat = p.location?.coordinates?.[1] || 0;
      const pLng = p.location?.coordinates?.[0] || 0;
      const distance = userLat !== undefined && userLng !== undefined && pLat && pLng
        ? calculateDistance(userLat, userLng, pLat, pLng)
        : undefined;

      const deliveryPoints = (p.deliveryPoints || [])
        .filter((dp: any) => dp.isActive !== false)
        .map((dp: any) => {
          const dpLat = dp.location?.coordinates?.[1] || 0;
          const dpLng = dp.location?.coordinates?.[0] || 0;
          const dpDistance = userLat !== undefined && userLng !== undefined && dpLat && dpLng
            ? calculateDistance(userLat, userLng, dpLat, dpLng)
            : undefined;
          return {
            _id: dp._id?.toString(),
            name: dp.name,
            location: dp.location,
            contactNumber: dp.contactNumber,
            distance: dpDistance,
            isActive: dp.isActive,
          };
        });

      const { delivery, ...rest } = p;
      return {
        ...rest,
        distance,
        deliveryPoints,
        delivery: {
          courier: courierReady(p),
          self: delivery?.self?.enabled ? { radiusKm: delivery.self.radiusKm, fee: delivery.self.fee, etaMinutes: delivery.self.etaMinutes } : null,
        },
      };
    };

    const hasLocation = Boolean(lat && lng && !isNaN(parseFloat(lat)) && !isNaN(parseFloat(lng)));
    const latitude = hasLocation ? parseFloat(lat!) : undefined;
    const longitude = hasLocation ? parseFloat(lng!) : undefined;

    // Query active & online partners
    const baseQuery: any = { isActive: true, isOnline: true };
    if (andFilters.length > 0) baseQuery.$and = andFilters;

    const selectFields = 'businessName location address.street address.city address.state address.zipCode pricing servicesOffered supportedPrinters deliveryPoints.name deliveryPoints.location deliveryPoints.isActive deliveryPoints.contactNumber phoneNumbers delivery';

    let partners = await Partner.find(baseQuery)
      .select(selectFields)
      .lean();

    // Fallback: If no partners are online, show active partners
    if (partners.length === 0) {
      const activeQuery: any = { isActive: true };
      if (andFilters.length > 0) activeQuery.$and = andFilters;
      partners = await Partner.find(activeQuery)
        .select(selectFields)
        .lean();
    }

    // Each partner's shops (shop 1 is created from the profile if the partner has none yet),
    // narrowed to shops that offer what the order needs
    const shopsByPartner = await getShopsForPartners(partners as any[]);
    const partnersList = partners
      .map((p: any) => {
        const formatted = formatPartner(p, latitude, longitude);
        const delivery = formatted.delivery;
        const shops = (shopsByPartner.get(String(p._id)) ?? [])
          .map((shop) => ({ shop, services: effectiveShopServices(p, shop) }))
          .filter(({ services }) => shopMeets(services, need))
          .map(({ shop, services }) => ({ ...formatShop(p, shop, services, latitude, longitude), delivery }));
        if (hasLocation) shops.sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity));
        return { ...formatted, shops };
      })
      // A partner whose shops all switched off what the order needs is not listed
      .filter((p) => p.shops.length > 0);

    // Sort by the closest shop if location is provided
    const closest = (p: (typeof partnersList)[number]) => Math.min(p.distance ?? Infinity, ...p.shops.map((s: { distance?: number }) => s.distance ?? Infinity));
    if (hasLocation) {
      partnersList.sort((a, b) => closest(a) - closest(b));
    }

    const totalCount = partnersList.length;
    const totalPages = Math.ceil(totalCount / limit) || 1;
    const paginatedPartners = partnersList.slice((page - 1) * limit, page * limit);

    return NextResponse.json({
      success: true,
      hasLocation,
      count: paginatedPartners.length,
      partners: paginatedPartners,
      shops: paginatedPartners.flatMap((p) => p.shops).sort((a, b) => (hasLocation ? (a.distance ?? Infinity) - (b.distance ?? Infinity) : 0)),
      deliveryPoints: paginatedPartners.flatMap((p) => p.deliveryPoints.map((dp: any) => ({ ...dp, partnerId: String(p._id), businessName: p.businessName }))),
      pagination: {
        total: totalCount,
        page,
        limit,
        totalPages
      }
    });

  } catch (error) {
    console.error('Error fetching nearby partners:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch nearby partners' },
      { status: 500 }
    );
  }
}
