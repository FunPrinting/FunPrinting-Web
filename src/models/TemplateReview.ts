import mongoose from 'mongoose';

/** A user's rating (1–5) and review of a template. One per (template, user). */
export interface ITemplateReview {
  _id: mongoose.Types.ObjectId;
  templateId: string; // DynamicTemplate.id
  userId: string; // User _id
  userEmail?: string; // for the reply email; never sent to the browser
  userName: string; // shown as "Riya S."
  rating: number;
  text: string;
  /** Set when the author changes the review. */
  editedAt?: Date;
  reply?: { text: string; at: Date; byUserId: string; editedAt?: Date };
  /** Hidden after 3 reports, until an admin looks at it. Hidden reviews don't count in the rating. */
  hidden?: boolean;
  reports?: Array<{ userId: string; reason: string; at: Date }>;
  createdAt: Date;
  updatedAt: Date;
}

const templateReviewSchema = new mongoose.Schema<ITemplateReview>(
  {
    templateId: { type: String, required: true },
    userId: { type: String, required: true },
    userEmail: { type: String, lowercase: true, trim: true },
    userName: { type: String, required: true, trim: true, maxlength: 80 },
    rating: { type: Number, required: true, min: 1, max: 5 },
    text: { type: String, default: '', maxlength: 1000 },
    editedAt: Date,
    reply: {
      type: new mongoose.Schema(
        { text: { type: String, required: true, maxlength: 1000 }, at: { type: Date, required: true }, byUserId: { type: String, required: true }, editedAt: Date },
        { _id: false }
      ),
      required: false,
    },
    hidden: { type: Boolean, default: false },
    reports: [{ _id: false, userId: { type: String, required: true }, reason: { type: String, maxlength: 200, default: '' }, at: { type: Date, default: Date.now } }],
  },
  { timestamps: true }
);

templateReviewSchema.index({ templateId: 1, userId: 1 }, { unique: true });
templateReviewSchema.index({ templateId: 1, hidden: 1, createdAt: -1 });
templateReviewSchema.index({ hidden: 1, updatedAt: -1 });

export default (mongoose.models.TemplateReview as mongoose.Model<ITemplateReview>) || mongoose.model<ITemplateReview>('TemplateReview', templateReviewSchema);
