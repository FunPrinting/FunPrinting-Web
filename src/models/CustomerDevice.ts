import mongoose, { Schema } from 'mongoose';

/**
 * One signed-in installation of the customer mobile app (see src/lib/customerAuth).
 *
 * Same design as PartnerDevice: the refresh token is stored only as a SHA-256 hash and
 * rotates on every use. The previous hash is kept; presenting it again after the grace
 * window means the token was copied, so the device is revoked.
 */
/** 'desktop': the customer desktop app (website in an Electron window, docs/APP_SIGNIN.md). */
export type CustomerPlatform = 'ios' | 'android' | 'desktop' | 'other';

export interface ICustomerDevice {
  _id: mongoose.Types.ObjectId;
  deviceId: string; // random id generated at sign-in, embedded in access tokens as `did`
  userId: string; // User._id
  name: string;
  platform: CustomerPlatform;
  appVersion?: string;
  refreshTokenHash: string;
  previousRefreshTokenHash?: string;
  rotatedAt?: Date; // when the refresh token last rotated (grace window for retries)
  refreshExpiresAt: Date;
  lastSeenAt: Date;
  lastIp?: string;
  revokedAt?: Date;
  revokedReason?: string;
  /** Expo push token of this installation (POST /api/customer/push-token); unset: no notifications. */
  expoPushToken?: string;
  pushPlatform?: 'ios' | 'android';
  pushTokenUpdatedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const deviceSchema = new Schema<ICustomerDevice>(
  {
    deviceId: { type: String, required: true, unique: true },
    userId: { type: String, required: true },
    name: { type: String, required: true, maxlength: 100 },
    platform: { type: String, enum: ['ios', 'android', 'desktop', 'other'], default: 'other' },
    appVersion: { type: String, maxlength: 40 },
    refreshTokenHash: { type: String, required: true },
    previousRefreshTokenHash: String,
    rotatedAt: Date,
    refreshExpiresAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true },
    lastIp: String,
    revokedAt: Date,
    revokedReason: String,
    expoPushToken: { type: String, maxlength: 255 },
    pushPlatform: { type: String, enum: ['ios', 'android'] },
    pushTokenUpdatedAt: Date,
  },
  { timestamps: true, collection: 'customer_devices' }
);

deviceSchema.index({ refreshTokenHash: 1 });
deviceSchema.index({ previousRefreshTokenHash: 1 }, { sparse: true });
deviceSchema.index({ userId: 1, revokedAt: 1 });
deviceSchema.index({ expoPushToken: 1 }, { sparse: true });

export default (mongoose.models.CustomerDevice as mongoose.Model<ICustomerDevice>) ||
  mongoose.model<ICustomerDevice>('CustomerDevice', deviceSchema);
