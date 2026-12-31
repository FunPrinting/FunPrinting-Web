import mongoose from 'mongoose';

/**
 * A file the template pipeline put in storage for a customer (filled documents,
 * converter inputs). They hold personal details, so the cleanup cron
 * (/api/cron/cleanup-files) deletes them after `deleteAfter`.
 */
export interface IGeneratedFile {
  _id: mongoose.Types.ObjectId;
  /** URL returned by uploadFile; every provider's deleteFile accepts it. */
  url: string;
  /** What deleteFile needs (the URL), plus the provider the file went to. */
  storageId: string;
  provider: 'r2' | 'oracle' | 'cloudinary';
  folder: string;
  kind: 'filled' | 'conversion_input';
  userId?: string;
  deleteAfter: Date;
  createdAt: Date;
  updatedAt: Date;
}

const generatedFileSchema = new mongoose.Schema<IGeneratedFile>(
  {
    url: { type: String, required: true },
    storageId: { type: String, required: true },
    provider: { type: String, enum: ['r2', 'oracle', 'cloudinary'], required: true },
    folder: { type: String, required: true },
    kind: { type: String, enum: ['filled', 'conversion_input'], required: true },
    userId: { type: String, required: false },
    deleteAfter: { type: Date, required: true },
  },
  { timestamps: true }
);

generatedFileSchema.index({ deleteAfter: 1 });
generatedFileSchema.index({ url: 1 });

export default (mongoose.models.GeneratedFile as mongoose.Model<IGeneratedFile>) || mongoose.model<IGeneratedFile>('GeneratedFile', generatedFileSchema);
