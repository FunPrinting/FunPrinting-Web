import mongoose from 'mongoose';
import type { TemplateEngineName, TemplateField } from '@/lib/templateFields';

/**
 * One published state of a template: its Word file, engine and fields. Version 1 is made when
 * the template is created; replacing the file or changing the engine or fields makes the next one
 * (DynamicTemplate.currentVersion). A paid purchase is pinned to the version it was bought at.
 * Templates from before versions have none stored and act as version 1 (their current state).
 */
export interface ITemplateVersion {
  templateId: string; // DynamicTemplate.id
  n: number;
  fileUrl: string;
  engine: TemplateEngineName;
  fields: TemplateField[];
  createdAt: Date;
}

const templateVersionSchema = new mongoose.Schema<ITemplateVersion>(
  {
    templateId: { type: String, required: true },
    n: { type: Number, required: true, min: 1 },
    fileUrl: { type: String, required: true },
    engine: { type: String, enum: ['classic', 'docxtemplater'], default: 'classic' },
    fields: { type: mongoose.Schema.Types.Mixed, default: [] },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

templateVersionSchema.index({ templateId: 1, n: 1 }, { unique: true });

export default (mongoose.models.TemplateVersion as mongoose.Model<ITemplateVersion>) ||
  mongoose.model<ITemplateVersion>('TemplateVersion', templateVersionSchema);
