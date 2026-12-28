import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireUser } from '@/lib/authz';
import { clearDevicePushToken, isExpoPushToken, savePushToken } from '@/lib/push/tokens';

export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' };

const bodySchema = z.object({
  token: z.string().refine(isExpoPushToken, 'Invalid Expo push token'),
  platform: z.enum(['ios', 'android']),
});

const onlyApp = () =>
  NextResponse.json({ success: false, error: 'Only the signed-in customer app can register for notifications' }, { status: 403, headers: NO_STORE });

/**
 * POST /api/customer/push-token { token: "ExponentPushToken[...]", platform: "ios" | "android" }
 * Authorization: Bearer <customer access token>. Saves the Expo push token on the
 * device in the token (`did`). → { success: true }
 */
export async function POST(request: NextRequest) {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  if (user.authMethod !== 'customer_app' || !user.deviceId) return onlyApp();
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: 'Send { token: an Expo push token, platform: "ios" or "android" }' }, { status: 400, headers: NO_STORE });
  }
  const saved = await savePushToken('customer', { deviceId: user.deviceId, userId: user.id }, parsed.data.token, parsed.data.platform);
  if (!saved) return NextResponse.json({ success: false, error: 'This device has been signed out' }, { status: 401, headers: NO_STORE });
  return NextResponse.json({ success: true }, { headers: NO_STORE });
}

/** DELETE /api/customer/push-token: stop notifications on this device. → { success: true } */
export async function DELETE(request: NextRequest) {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;
  if (user.authMethod !== 'customer_app' || !user.deviceId) return onlyApp();
  const cleared = await clearDevicePushToken('customer', { deviceId: user.deviceId, userId: user.id });
  if (!cleared) return NextResponse.json({ success: false, error: 'This device has been signed out' }, { status: 401, headers: NO_STORE });
  return NextResponse.json({ success: true }, { headers: NO_STORE });
}
