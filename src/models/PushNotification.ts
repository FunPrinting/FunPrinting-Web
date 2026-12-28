import mongoose, { Schema } from 'mongoose';

/**
 * One push notification intent that was sent (src/lib/push/notify.ts).
 *
 * `key` is unique, so the same intent (e.g. "order ORD123 is ready for pickup") is sent
 * once even when the status change is reported several times (job heartbeats, a webhook
 * and the reconcile job, a retried request). Rows expire after 90 days.
 */
export interface IPushNotification {
  _id: mongoose.Types.ObjectId;
  /** e.g. "customer:order_ready:ORD123", "partner:new_order:ORD123" */
  key: string;
  audience: 'customer' | 'partner';
  kind: string;
  orderId?: string;
  conversationId?: string;
  /** Messages handed to Expo (0 when every token was rejected). */
  sent: number;
  createdAt: Date;
}

const schema = new Schema<IPushNotification>(
  {
    key: { type: String, required: true, unique: true, maxlength: 200 },
    audience: { type: String, enum: ['customer', 'partner'], required: true },
    kind: { type: String, required: true, maxlength: 40 },
    orderId: String,
    conversationId: String,
    sent: { type: Number, default: 0 },
    createdAt: { type: Date, default: () => new Date() },
  },
  { collection: 'push_notifications', versionKey: false }
);

schema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });

export default (mongoose.models.PushNotification as mongoose.Model<IPushNotification>) ||
  mongoose.model<IPushNotification>('PushNotification', schema);
