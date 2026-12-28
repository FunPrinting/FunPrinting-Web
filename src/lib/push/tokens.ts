import 'server-only';
import connectDB from '@/lib/mongodb';
import CustomerDevice from '@/models/CustomerDevice';
import PartnerDevice from '@/models/PartnerDevice';

/**
 * Expo push tokens, stored on the signed-in device they belong to:
 * - customer app: CustomerDevice.expoPushToken (POST /api/customer/push-token)
 * - partner phone app: PartnerDevice.expoPushToken (POST /api/partner/push-token)
 *
 * A token identifies one app installation. When it is registered for a device, any other
 * device row holding the same token (an earlier sign-in on the same phone) loses it, so a
 * phone never gets the same notification twice or another account's notifications.
 */
export type PushAudience = 'customer' | 'partner';
export type PushPlatform = 'ios' | 'android';

const TOKEN_RE = /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{1,200}\]$/;

export function isExpoPushToken(token: unknown): token is string {
  return typeof token === 'string' && token.length <= 255 && TOKEN_RE.test(token);
}

const modelFor = (audience: PushAudience) => (audience === 'customer' ? CustomerDevice : PartnerDevice) as typeof PartnerDevice;

/** Saves the token on the device (must be signed in). False when the device is not found. */
export async function savePushToken(
  audience: PushAudience,
  match: { deviceId: string; userId?: string; partnerId?: string },
  token: string,
  platform: PushPlatform,
  extra: Record<string, unknown> = {}
): Promise<boolean> {
  await connectDB();
  const Model = modelFor(audience);
  const filter: Record<string, unknown> = { deviceId: match.deviceId, revokedAt: { $exists: false } };
  if (match.userId) filter.userId = match.userId;
  if (match.partnerId) filter.partnerId = match.partnerId;
  const res = await Model.updateOne(filter, { $set: { expoPushToken: token, pushPlatform: platform, pushTokenUpdatedAt: new Date(), ...extra } });
  if (!res.matchedCount) return false;
  await Model.updateMany(
    { expoPushToken: token, deviceId: { $ne: match.deviceId } },
    { $unset: { expoPushToken: '', pushPlatform: '', pushTokenUpdatedAt: '' } }
  );
  return true;
}

/** Removes the device's token. False when the device is not found. */
export async function clearDevicePushToken(audience: PushAudience, match: { deviceId: string; userId?: string; partnerId?: string }): Promise<boolean> {
  await connectDB();
  const filter: Record<string, unknown> = { deviceId: match.deviceId, revokedAt: { $exists: false } };
  if (match.userId) filter.userId = match.userId;
  if (match.partnerId) filter.partnerId = match.partnerId;
  const res = await modelFor(audience).updateOne(filter, { $unset: { expoPushToken: '', pushPlatform: '', pushTokenUpdatedAt: '' } });
  return res.matchedCount > 0;
}

/** Expo says the app is no longer installed (DeviceNotRegistered): forget the token everywhere. */
export async function clearInvalidPushTokens(audience: PushAudience, tokens: string[]): Promise<number> {
  if (!tokens.length) return 0;
  await connectDB();
  const res = await modelFor(audience).updateMany(
    { expoPushToken: { $in: tokens } },
    { $unset: { expoPushToken: '', pushPlatform: '', pushTokenUpdatedAt: '' } }
  );
  return res.modifiedCount;
}
