import mongoose from 'mongoose';
import type { TemplateEngineName, TemplateField } from '@/lib/templateFields';

export interface IDynamicTemplate {
  _id: string;
  id: string;
  name: string;
  description: string;
  /** Legacy: no longer shown or asked for. Kept for existing data. */
  category?: string;
  pdfUrl: string;
  wordUrl?: string; // URL to the Word template file in cloud storage
  /** Page-1 PNG with the preview watermark (src/lib/previews), made after create / file update. */
  previewUrl?: string;
  wordContent?: any; // JSON structure for backward compatibility
  placeholders: string[];
  formSchema?: any[]; // Form schema for dynamic form generation
  /** How the Word file is filled: 'classic' (Standard, fields only) or 'docxtemplater' (Advanced, lists and yes/no parts). */
  engine?: TemplateEngineName;
  /** Form fields with their types. Older templates have none: read them with fieldsOf() (src/lib/templateFields.ts). */
  fields?: TemplateField[];
  /** Latest TemplateVersion number; templates from before versions are version 1. */
  currentVersion?: number;
  // Technical details for different template types
  os?: string;
  dbms?: string;
  programmingLanguage?: string;
  framework?: string;
  tools?: string[];
  // Metadata
  createdBy: string; // Backward compatible - stores email
  createdByUserId?: mongoose.Types.ObjectId; // Reference to User
  createdByEmail?: string; // User email for display
  createdByName?: string; // User name for display
  isPublic: boolean; // Controls visibility to all users
  createdByType: 'user' | 'admin'; // Distinguish user vs admin created templates
  // Monetization
  isPaid?: boolean; // Whether this template charges a fee per use
  price?: number; // Template price in INR
  allowFreeDownload?: boolean; // If true, filled document can be downloaded without payment
  creatorPayoutMethod?: 'upi' | 'bank'; // Preferred payout method for this template
  creatorUpiId?: string; // UPI ID for payouts
  creatorBankDetails?: {
    accountHolderName?: string;
    accountNumber?: string;
    ifscCode?: string;
    bankName?: string;
  };
  // Reviews (TemplateReview), kept up to date atomically; hidden reviews don't count
  ratingSum?: number;
  ratingCount?: number;
  ratingAvg?: number;
  createdAt: Date;
  updatedAt: Date;
}

const dynamicTemplateSchema = new mongoose.Schema<IDynamicTemplate>({
  id: {
    type: String,
    required: true,
    unique: true
  },
  name: {
    type: String,
    required: true,
    trim: true
  },
  description: {
    type: String,
    required: true,
    trim: true
  },
  // Legacy, optional: no longer shown or asked for; existing values are kept
  category: {
    type: String,
    required: false,
    enum: ['lab-manual', 'assignment', 'report', 'certificate', 'other']
  },
  pdfUrl: {
    type: String,
    required: true
  },
  wordUrl: {
    type: String,
    required: false
  },
  previewUrl: {
    type: String,
    required: false
  },
  wordContent: {
    type: mongoose.Schema.Types.Mixed,
    required: false
  },
  placeholders: [{
    type: String,
    required: true
  }],
  formSchema: [{
    type: mongoose.Schema.Types.Mixed,
    required: false
  }],
  engine: {
    type: String,
    enum: ['classic', 'docxtemplater'],
    default: 'classic'
  },
  fields: {
    type: [mongoose.Schema.Types.Mixed],
    default: undefined
  },
  currentVersion: {
    type: Number,
    min: 1,
    default: 1
  },
  // Technical details
  os: {
    type: String,
    trim: true
  },
  dbms: {
    type: String,
    trim: true
  },
  programmingLanguage: {
    type: String,
    trim: true
  },
  framework: {
    type: String,
    trim: true
  },
  tools: [{
    type: String,
    trim: true
  }],
  // Metadata
  createdBy: {
    type: String,
    required: true
  },
  createdByUserId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false
  },
  createdByEmail: {
    type: String,
    required: false,
    trim: true,
    lowercase: true
  },
  createdByName: {
    type: String,
    required: false,
    trim: true
  },
  isPublic: {
    type: Boolean,
    default: false,
    required: true
  },
  createdByType: {
    type: String,
    enum: ['user', 'admin'],
    default: 'user',
    required: true
  },
  // Monetization
  isPaid: {
    type: Boolean,
    default: false
  },
  price: {
    type: Number,
    required: false,
    min: 0
  },
  allowFreeDownload: {
    type: Boolean,
    default: true
  },
  creatorPayoutMethod: {
    type: String,
    enum: ['upi', 'bank'],
    required: false
  },
  creatorUpiId: {
    type: String,
    required: false,
    trim: true
  },
  creatorBankDetails: {
    accountHolderName: { type: String, required: false, trim: true },
    accountNumber: { type: String, required: false, trim: true },
    ifscCode: { type: String, required: false, trim: true },
    bankName: { type: String, required: false, trim: true }
  },
  ratingSum: { type: Number, default: 0, min: 0 },
  ratingCount: { type: Number, default: 0, min: 0 },
  ratingAvg: { type: Number, default: 0, min: 0, max: 5 }
}, {
  timestamps: true
});

// Create index for better search performance
dynamicTemplateSchema.index({ category: 1, createdAt: -1 });
dynamicTemplateSchema.index({ name: 'text', description: 'text' });
dynamicTemplateSchema.index({ createdByUserId: 1, createdAt: -1 });
dynamicTemplateSchema.index({ isPublic: 1, createdAt: -1 });
dynamicTemplateSchema.index({ createdByEmail: 1 });
dynamicTemplateSchema.index({ isPaid: 1, createdAt: -1 });

export default mongoose.models.DynamicTemplate || mongoose.model<IDynamicTemplate>('DynamicTemplate', dynamicTemplateSchema);
