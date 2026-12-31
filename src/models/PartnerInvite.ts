import mongoose, { Schema } from 'mongoose';

/**
 * An invitation to join a shop's team (docs/PARTNER_TEAM.md). The owner invites an email; the
 * person is added to Partner.team only when they accept, signed in with that same email.
 *
 * - Valid for 7 days (like GitHub and Shopify invitations). Resending rotates the link and
 *   starts a new 7 days.
 * - Only the SHA-256 of the link token is stored; the link works once.
 * - One open invitation per shop and email (status pending).
 */
export interface IPartnerInvite {
  partnerId: string;
  email: string;
  tokenHash: string;
  invitedBy: string; // User._id of the owner
  status: 'pending' | 'accepted' | 'declined' | 'cancelled';
  expiresAt: Date;
  sentAt: Date;
  respondedAt?: Date;
  acceptedBy?: string;
  createdAt?: Date;
}

const inviteSchema = new Schema<IPartnerInvite>(
  {
    partnerId: { type: String, required: true },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    tokenHash: { type: String, required: true, unique: true },
    invitedBy: { type: String, required: true },
    status: { type: String, enum: ['pending', 'accepted', 'declined', 'cancelled'], required: true, default: 'pending' },
    expiresAt: { type: Date, required: true },
    sentAt: { type: Date, required: true },
    respondedAt: Date,
    acceptedBy: String,
  },
  { collection: 'partner_invites', timestamps: true }
);
inviteSchema.index({ partnerId: 1, email: 1 }, { unique: true, partialFilterExpression: { status: 'pending' }, name: 'one_open_invite' });
inviteSchema.index({ email: 1, status: 1 });
// Closed and long-expired invitations are removed after 90 days
inviteSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600, partialFilterExpression: { status: { $in: ['accepted', 'declined', 'cancelled'] } } });

export default (mongoose.models.PartnerInvite as mongoose.Model<IPartnerInvite>) ||
  mongoose.model<IPartnerInvite>('PartnerInvite', inviteSchema);
