import mongoose from 'mongoose';

/**
 * A signed-in user made a document from a template without buying it (free template, or
 * free for them). One record per (template, user); `count` is how many documents.
 * Used for review eligibility and search popularity. Paid uses are Payment records.
 */
export interface ITemplateUse {
  templateId: string; // DynamicTemplate.id
  userId?: string; // User _id
  userEmail?: string;
  count: number;
  /** First and latest use. */
  firstAt: Date;
  at: Date;
}

const templateUseSchema = new mongoose.Schema<ITemplateUse>({
  templateId: { type: String, required: true },
  userId: { type: String },
  userEmail: { type: String, lowercase: true, trim: true },
  count: { type: Number, default: 1, min: 0 },
  firstAt: { type: Date, default: Date.now },
  at: { type: Date, default: Date.now },
});

templateUseSchema.index({ templateId: 1, userId: 1 }, { unique: true, partialFilterExpression: { userId: { $type: 'string' } } });
templateUseSchema.index({ templateId: 1, userEmail: 1 });

export default (mongoose.models.TemplateUse as mongoose.Model<ITemplateUse>) || mongoose.model<ITemplateUse>('TemplateUse', templateUseSchema);
