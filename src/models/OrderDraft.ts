import mongoose, { Schema } from 'mongoose';
import type { DraftState, OrderDraftData } from '@/lib/chatOrder/types';

/**
 * An order being put together in a chat (/chat). See src/lib/chatOrder/types.ts.
 *
 * Its own collection rather than a field of Conversation:
 * - a conversation has many orders over time (one draft each; the newest is current,
 *   older ones keep their orderId so status updates still find the thread);
 * - drafts are written on every tap, guarded by `version` (optimistic concurrency), and
 *   must not race the conversation's unread counters and AI-throttle fields;
 * - the draft is channel-agnostic: a WhatsApp thread could own drafts the same way.
 *
 * `seq` numbers the drafts of a conversation; the unique index stops two requests from
 * creating two current drafts at once.
 */
export interface IOrderDraft extends Omit<OrderDraftData, 'id'> {
  _id: mongoose.Types.ObjectId;
  seq: number;
  createdAt: Date;
  updatedAt: Date;
}

const STATES: DraftState[] = ['collecting', 'quoted', 'awaiting_payment', 'paid', 'cancelled'];

const orderDraftSchema = new Schema<IOrderDraft>(
  {
    conversationId: { type: String, required: true },
    seq: { type: Number, required: true, default: 1 },
    userId: { type: String, required: true },
    userEmail: { type: String, required: true, lowercase: true, index: true },
    partnerId: String,
    shopId: String,
    state: { type: String, enum: STATES, required: true, default: 'collecting' },
    // Items, delivery, quote and payment are validated by the engine and checkout; stored as-is
    items: { type: Schema.Types.Mixed, default: () => [] },
    selectedItemId: String,
    delivery: { type: Schema.Types.Mixed, default: () => ({ type: 'pickup' }) },
    quote: Schema.Types.Mixed,
    payment: Schema.Types.Mixed,
    orderId: { type: String, index: { sparse: true } },
    customer: { _id: false, name: { type: String, default: 'Customer' }, phone: String },
    awaiting: { type: Schema.Types.Mixed, default: null },
    quoteSeq: { type: Number, default: 0 },
    statusPosted: { type: [String], default: [] },
    version: { type: Number, required: true, default: 0 },
  },
  { timestamps: true, minimize: false }
);

orderDraftSchema.index({ conversationId: 1, seq: -1 }, { unique: true });

export default (mongoose.models.OrderDraft as mongoose.Model<IOrderDraft>) || mongoose.model<IOrderDraft>('OrderDraft', orderDraftSchema);
