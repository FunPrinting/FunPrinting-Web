import { NextRequest, NextResponse } from 'next/server';
import { withRequestLogger } from '@/lib/logger';
import Shop, { type IShop } from '@/models/Shop';
import { shopServicesViolations } from '@/lib/catalog';
import { partnerShopView } from '@/lib/shops/service';
import { badRequest, notFound, ownedShop, shopOwner } from '@/lib/shops/http';
import { firstIssue, updateShopSchema } from '@/lib/shops/validation';

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ id: string }> };

const lastShop = () =>
  NextResponse.json({ success: false, error: 'This is your only active shop. Add another shop before deactivating this one.' }, { status: 409 });

/** True if deactivating `shop` would leave the partner without an active shop. */
async function isLastActive(shop: IShop): Promise<boolean> {
  if (!shop.isActive) return false;
  return (await Shop.countDocuments({ partnerId: shop.partnerId, isActive: true, _id: { $ne: shop._id } })) === 0;
}

/** After deactivating: if two requests raced and no active shop is left, undo this one. */
async function undoIfNoneLeft(shop: IShop): Promise<boolean> {
  if (await Shop.exists({ partnerId: shop.partnerId, isActive: true })) return false;
  await Shop.updateOne({ _id: shop._id }, { $set: { isActive: true } });
  return true;
}

/**
 * PATCH /api/partner/shops/[id] { name?, address?, location? (null clears), phone?, openHours?, services?, isActive? }
 * `services` replaces the shop's switches (fields left out follow the partner).
 */
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const owner = await shopOwner(request);
  if (owner instanceof NextResponse) return owner;
  const { id } = await params;
  const shop = await ownedShop(owner.partnerId, id);
  if (!shop) return notFound();
  const parsed = updateShopSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return badRequest(firstIssue(parsed.error));
  const body = parsed.data;
  if (body.services) {
    const violations = shopServicesViolations(owner.partner, body.services);
    if (violations.length) return badRequest(violations[0]);
  }
  if (body.isActive === false && (await isLastActive(shop))) return lastShop();

  const $set: Record<string, unknown> = {};
  const $unset: Record<string, ''> = {};
  if (body.name !== undefined) $set.name = body.name;
  if (body.address !== undefined) $set.address = { ...(shop.address ?? {}), ...body.address };
  if (body.location === null) $unset.location = '';
  else if (body.location) $set.location = body.location;
  for (const key of ['phone', 'openHours'] as const) {
    const v = body[key];
    if (v === null || v === '') $unset[key] = '';
    else if (v !== undefined) $set[key] = v;
  }
  if (body.services !== undefined) $set.services = body.services;
  if (body.isActive !== undefined) $set.isActive = body.isActive;
  try {
    const updated = await Shop.findOneAndUpdate(
      { _id: shop._id, partnerId: owner.partnerId },
      { ...(Object.keys($set).length ? { $set } : {}), ...(Object.keys($unset).length ? { $unset } : {}) },
      { returnDocument: 'after' }
    ).lean<IShop | null>();
    if (!updated) return notFound();
    if (body.isActive === false && shop.isActive && (await undoIfNoneLeft(updated))) return lastShop();
    return NextResponse.json({ success: true, shop: partnerShopView(updated, owner.partner) });
  } catch (error) {
    withRequestLogger(request, { partnerId: owner.partnerId }).error({ err: error, shopId: id }, 'updating shop failed');
    return NextResponse.json({ success: false, error: 'Could not save the shop' }, { status: 500 });
  }
}

/**
 * DELETE /api/partner/shops/[id]: deactivates the shop (isActive = false); it keeps its
 * code and history and can be switched on again with PATCH { isActive: true }.
 * The last active shop can't be deactivated (409).
 */
export async function DELETE(request: NextRequest, { params }: Ctx) {
  const owner = await shopOwner(request);
  if (owner instanceof NextResponse) return owner;
  const { id } = await params;
  const shop = await ownedShop(owner.partnerId, id);
  if (!shop) return notFound();
  if (await isLastActive(shop)) return lastShop();
  const updated = await Shop.findOneAndUpdate({ _id: shop._id, partnerId: owner.partnerId }, { $set: { isActive: false } }, { returnDocument: 'after' }).lean<IShop | null>();
  if (!updated) return notFound();
  if (shop.isActive && (await undoIfNoneLeft(updated))) return lastShop();
  return NextResponse.json({ success: true, shop: partnerShopView(updated, owner.partner) });
}
