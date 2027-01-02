import mongoose from 'mongoose';

export interface ICreatorEarning {
  _id: string;
  creatorUserId: mongoose.Types.ObjectId;
  templateId: string;
  orderId: string;
  razorpayPaymentId?: string;
  amount: number; // Amount to be paid to creator (INR)
  /** Amount before any partial refund (INR); set by the first partial refund, so later ones compute from it. */
  originalAmount?: number;
  platformShareAmount?: number; // Platform earnings for this order (for reporting)
  /**
   * pending: owed, paid by hand (admin "Mark as paid"); transferred: sent by Razorpay Route
   * at the sale (held until the document is generated, then released); paid: paid by hand;
   * cancelled: refunded in full.
   */
  status: 'pending' | 'processing' | 'transferred' | 'paid' | 'failed' | 'cancelled';
  /** Route transfer of the creator share (trf_...), when the creator has a linked account. */
  razorpayTransferId?: string;
  /** When the held transfer was released to the creator. */
  transferReleasedAt?: Date;
  payoutMethod?: 'upi' | 'bank';
  payoutDestination?: string; // e.g. UPI ID or masked account details
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const creatorEarningSchema = new mongoose.Schema<ICreatorEarning>({
  creatorUserId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  templateId: {
    type: String,
    required: true,
  },
  orderId: {
    type: String,
    required: true,
  },
  razorpayPaymentId: {
    type: String,
    required: false,
  },
  amount: {
    type: Number,
    required: true,
    min: 0,
  },
  originalAmount: {
    type: Number,
    required: false,
    min: 0,
  },
  platformShareAmount: {
    type: Number,
    required: false,
    min: 0,
  },
  status: {
    type: String,
    enum: ['pending', 'processing', 'transferred', 'paid', 'failed', 'cancelled'],
    default: 'pending',
    required: true,
  },
  razorpayTransferId: {
    type: String,
    required: false,
  },
  transferReleasedAt: {
    type: Date,
    required: false,
  },
  payoutMethod: {
    type: String,
    enum: ['upi', 'bank'],
    required: false,
  },
  payoutDestination: {
    type: String,
    required: false,
  },
  notes: {
    type: String,
    required: false,
  },
}, {
  timestamps: true,
});

creatorEarningSchema.index({ creatorUserId: 1, createdAt: -1 });
creatorEarningSchema.index({ templateId: 1, createdAt: -1 });
creatorEarningSchema.index({ orderId: 1 }, { unique: true });
creatorEarningSchema.index({ status: 1, createdAt: -1 });

export default mongoose.models.CreatorEarning || mongoose.model<ICreatorEarning>('CreatorEarning', creatorEarningSchema);



