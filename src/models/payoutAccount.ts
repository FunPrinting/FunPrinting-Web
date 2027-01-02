import mongoose from 'mongoose';

/**
 * Masked payout destination behind a Razorpay Route linked account (docs/PAYOUTS.md).
 * Used by shops (Partner.payout) and template creators (User.creatorPayout). The full
 * account number / UPI ID is sent to Razorpay only and never stored.
 */
export interface IPayoutAccount {
  method: 'upi' | 'bank_account';
  display: string; // masked: ab••••@okaxis, HDFC0001234 •••• 6789
  beneficiaryName: string;
  status: 'pending' | 'active' | 'failed';
  failureReason?: string;
  linkedAccountId?: string; // acc_...
  settlementAccountId?: string;
  updatedAt: Date;
  lastCheckedAt?: Date;
}

export const payoutAccountSchema = new mongoose.Schema<IPayoutAccount>(
  {
    method: { type: String, enum: ['upi', 'bank_account'], required: true },
    display: { type: String, required: true, maxlength: 60 },
    beneficiaryName: { type: String, required: true, maxlength: 120 },
    status: { type: String, enum: ['pending', 'active', 'failed'], required: true },
    failureReason: { type: String, maxlength: 300 },
    linkedAccountId: { type: String },
    settlementAccountId: { type: String },
    updatedAt: { type: Date, required: true },
    lastCheckedAt: { type: Date },
  },
  { _id: false }
);
