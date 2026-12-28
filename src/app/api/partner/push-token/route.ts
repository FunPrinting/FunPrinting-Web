import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { resolvePartnerRequest } from '@/lib/authz';
import connectDB from '@/lib/mongodb';
import PartnerDevice from '@/models/PartnerDevice';
import { clearDevicePushToken, isExpoPushToken, savePushToken } from '@/lib/push/tokens';

export const runtime = 'nodejs';

const bodySchema = z.object({
  token: z.string().refine(isExpoPushToken, 'Invalid Expo push token'),
  platform: z.enum(['ios', 'android']),
  pushPrefs: z.strictObject({ newOrders: z.boolean().optional(), chat: z.boolean().optional() }).optional(),
});

const onlyApps = () => NextResponse.json({ success: false, error: 'Only a signed-in partner app can register for notifications' }, { status: 403 });

async function currentPrefs(deviceId: string) {
  const d = await PartnerDevice.findOne({ deviceId }).select('pushPrefs').lean<{ pushPrefs?: { newOrders?: boolean; chat?: boolean } } | null>();
  return { newOrders: d?.pushPrefs?.newOrders !== false, chat: d?.pushPrefs?.chat !== false };
}

/**
 * POST /api/partner/push-token
 *   { token: "ExponentPushToken[...]", platform: "ios" | "android", pushPrefs?: { newOrders?: boolean, chat?: boolean } }
 * Authorization: Bearer <partner access token> (device sign-in). Saves the token on the
 * calling device; pushPrefs fields that are sent replace the stored ones (default true).
 * → { success: true, pushPrefs: { newOrders, chat } }
 */
export async function POST(request: NextRequest) {
  const resolved = await resolvePartnerRequest(request, { allowInactive: true });
  if (resolved instanceof NextResponse) return resolved;
  if (!resolved.deviceId) return onlyApps();
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: 'Send { token: an Expo push token, platform: "ios" or "android", pushPrefs?: { newOrders?, chat? } }' },
      { status: 400 }
    );
  }
  const { token, platform, pushPrefs } = parsed.data;
  const prefs: Record<string, boolean> = {};
  if (pushPrefs?.newOrders !== undefined) prefs['pushPrefs.newOrders'] = pushPrefs.newOrders;
  if (pushPrefs?.chat !== undefined) prefs['pushPrefs.chat'] = pushPrefs.chat;
  const saved = await savePushToken('partner', { deviceId: resolved.deviceId, partnerId: String(resolved.partner._id) }, token, platform, prefs);
  if (!saved) return NextResponse.json({ success: false, error: 'Device not found' }, { status: 404 });
  await connectDB();
  return NextResponse.json({ success: true, pushPrefs: await currentPrefs(resolved.deviceId) });
}

/** DELETE /api/partner/push-token: stop notifications on this device (pushPrefs are kept). → { success: true } */
export async function DELETE(request: NextRequest) {
  const resolved = await resolvePartnerRequest(request, { allowInactive: true });
  if (resolved instanceof NextResponse) return resolved;
  if (!resolved.deviceId) return onlyApps();
  const cleared = await clearDevicePushToken('partner', { deviceId: resolved.deviceId, partnerId: String(resolved.partner._id) });
  if (!cleared) return NextResponse.json({ success: false, error: 'Device not found' }, { status: 404 });
  return NextResponse.json({ success: true });
}
