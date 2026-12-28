import mongoose, { Schema } from 'mongoose';

/**
 * An Expo push ticket whose receipt has not been checked yet (src/lib/push/expo.ts).
 *
 * Expo accepts a message with a ticket id; whether the phone's push service took it is
 * only known from the receipt, available about 15 minutes later. A DeviceNotRegistered
 * receipt (app uninstalled) clears the token. Rows are deleted once checked and expire
 * after 2 days (Expo keeps receipts for 24 hours).
 */
export interface IPushTicket {
  _id: mongoose.Types.ObjectId;
  ticketId: string;
  token: string;
  audience: 'customer' | 'partner';
  createdAt: Date;
}

const schema = new Schema<IPushTicket>(
  {
    ticketId: { type: String, required: true, unique: true },
    token: { type: String, required: true },
    audience: { type: String, enum: ['customer', 'partner'], required: true },
    createdAt: { type: Date, default: () => new Date() },
  },
  { collection: 'push_tickets', versionKey: false }
);

schema.index({ createdAt: 1 }, { expireAfterSeconds: 2 * 24 * 3600 });

export default (mongoose.models.PushTicket as mongoose.Model<IPushTicket>) ||
  mongoose.model<IPushTicket>('PushTicket', schema);
