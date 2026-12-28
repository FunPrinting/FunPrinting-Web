import 'server-only';
import { NextResponse } from 'next/server';
import { resolvePartnerRequest } from '@/lib/authz';
import connectDB from '@/lib/mongodb';
import Shop, { type IShop } from '@/models/Shop';
import type { CatalogPartner } from '@/lib/catalog';
import type { PartnerForFirstShop } from '@/lib/shops/firstShop';

/** The partner shop API caller: app bearer token or web dashboard session (same as other partner routes). */
export async function shopOwner(request: Request): Promise<{ partnerId: string; partner: CatalogPartner & PartnerForFirstShop; deviceId?: string } | NextResponse> {
  // Unapproved partners can set up their shops before going live, like their profile
  const resolved = await resolvePartnerRequest(request, { allowInactive: true });
  if (resolved instanceof NextResponse) return resolved;
  const doc = resolved.partner;
  const partner = typeof doc?.toObject === 'function' ? doc.toObject() : doc;
  return { partnerId: String(partner._id), partner, deviceId: resolved.deviceId };
}

export const notFound = () => NextResponse.json({ success: false, error: 'Shop not found' }, { status: 404 });
export const badRequest = (error: string) => NextResponse.json({ success: false, error }, { status: 400 });

/** One of the caller's shops (any status); null for other partners' shops and bad ids. */
export async function ownedShop(partnerId: string, id: string): Promise<IShop | null> {
  if (!/^[0-9a-fA-F]{24}$/.test(id)) return null;
  await connectDB();
  return Shop.findOne({ _id: id, partnerId }).lean<IShop | null>();
}
