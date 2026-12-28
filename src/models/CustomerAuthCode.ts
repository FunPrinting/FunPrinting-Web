import mongoose, { Schema } from 'mongoose';

/**
 * One-time sign-in code for the customer app (authorization code + PKCE).
 * Valid for 60 seconds, usable once, bound to the PKCE challenge the app sent.
 * Only the hash of the code is stored. Kept apart from the partner DeviceAuthCode
 * collection so a code issued for one app can never be redeemed by the other.
 */
export interface ICustomerAuthCode {
  codeHash: string;
  challenge: string; // base64url(SHA-256(code_verifier))
  userId: string;
  redirectUri: string;
  deviceName?: string;
  platform?: string;
  expiresAt: Date;
  usedAt?: Date;
}

const codeSchema = new Schema<ICustomerAuthCode>(
  {
    codeHash: { type: String, required: true, unique: true },
    challenge: { type: String, required: true },
    userId: { type: String, required: true },
    redirectUri: { type: String, required: true },
    deviceName: { type: String, maxlength: 100 },
    platform: { type: String, maxlength: 20 },
    expiresAt: { type: Date, required: true },
    usedAt: Date,
  },
  { collection: 'customer_auth_codes' }
);

// Removed by MongoDB shortly after expiry
codeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 300 });

export default (mongoose.models.CustomerAuthCode as mongoose.Model<ICustomerAuthCode>) ||
  mongoose.model<ICustomerAuthCode>('CustomerAuthCode', codeSchema);
