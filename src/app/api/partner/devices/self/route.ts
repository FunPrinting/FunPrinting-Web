import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { resolvePartnerRequest } from '@/lib/authz';
import connectDB from '@/lib/mongodb';
import PartnerDevice from '@/models/PartnerDevice';
import Shop from '@/models/Shop';

export const runtime = 'nodejs';

const onlyApps = () => NextResponse.json({ success: false, error: 'Only a signed-in partner app can do this' }, { status: 403 });
const DEVICE_FIELDS = 'deviceId name platform appVersion shopId lastSeenAt createdAt';

async function shopNameOf(shopId?: string | null): Promise<string | null> {
  if (!shopId || !/^[0-9a-fA-F]{24}$/.test(shopId)) return null;
  const shop = await Shop.findById(shopId).select('name').lean<{ name: string } | null>();
  return shop?.name ?? null;
}

/** GET /api/partner/devices/self: the calling app's device, with its shop. */
export async function GET(request: NextRequest) {
  const resolved = await resolvePartnerRequest(request, { allowInactive: true });
  if (resolved instanceof NextResponse) return resolved;
  if (!resolved.deviceId) return onlyApps();
  await connectDB();
  const device = await PartnerDevice.findOne({ deviceId: resolved.deviceId, partnerId: String(resolved.partner._id), revokedAt: { $exists: false } })
    .select(DEVICE_FIELDS)
    .lean<{ shopId?: string } & Record<string, unknown>>();
  if (!device) return NextResponse.json({ success: false, error: 'Device not found' }, { status: 404 });
  return NextResponse.json({ success: true, device: { ...device, shopId: device.shopId ?? null, shopName: await shopNameOf(device.shopId) } });
}

const body = z.strictObject({ shopId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid shop').nullable() });

/**
 * PATCH /api/partner/devices/self { shopId: string | null }
 * The calling app (device from its access token) says which shop it prints for; null
 * clears it. The shop must be an active shop of the same partner.
 */
export async function PATCH(request: NextRequest) {
  const resolved = await resolvePartnerRequest(request, { allowInactive: true });
  if (resolved instanceof NextResponse) return resolved;
  if (!resolved.deviceId) return onlyApps();
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ success: false, error: 'shopId must be a shop id or null' }, { status: 400 });
  const partnerId = String(resolved.partner._id);
  await connectDB();
  const { shopId } = parsed.data;
  if (shopId && !(await Shop.exists({ _id: shopId, partnerId, isActive: true }))) {
    return NextResponse.json({ success: false, error: 'Shop not found' }, { status: 404 });
  }
  const device = await PartnerDevice.findOneAndUpdate(
    { deviceId: resolved.deviceId, partnerId, revokedAt: { $exists: false } },
    shopId ? { $set: { shopId } } : { $unset: { shopId: '' } },
    { returnDocument: 'after' }
  )
    .select(DEVICE_FIELDS)
    .lean<{ shopId?: string } & Record<string, unknown>>();
  if (!device) return NextResponse.json({ success: false, error: 'Device not found' }, { status: 404 });
  // The device's job list changes with its shop
  const { notifyPartnerJobs } = await import('@/lib/wssClient');
  await notifyPartnerJobs(partnerId, 'updated').catch(() => undefined);
  return NextResponse.json({ success: true, device: { ...device, shopId: device.shopId ?? null, shopName: await shopNameOf(device.shopId) } });
}
