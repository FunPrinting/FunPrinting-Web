import mongoose from 'mongoose';

export interface IOrder {
  _id: string;
  orderId: string;
  customerInfo: {
    name: string;
    phone: string;
    /** Owner identity: the signed-in account's email (see src/lib/orderOwner.ts). */
    email: string;
  };
  /** User._id of the signed-in account that placed the order. Missing on older orders. */
  userId?: string;
  /** The customer deleted their account: personal data was removed (docs/ACCOUNT_DELETION.md). */
  deletedUser?: boolean;
  /** Email the customer typed at checkout, when it differs from the account email. */
  contactEmail?: string;
  /** Placed without signing in (guest checkout, docs/PAYMENTS.md#guest-checkout). */
  guest?: boolean;
  guestAccess?: {
    name: string;
    phone: string; // 10 digits
    email?: string;
    /** SHA-256 (hex) of the private link token; the token itself is never stored. */
    tokenHash: string;
    /** Token sealed for the receipt email only (AES-GCM); removed once the email is sent. */
    tokenSealed?: string;
    /** What the customer tells the shop at pickup (name is the backup). */
    pickupCode: string;
    claimedAt?: Date;
  };
  /** Platform discount taken off the subtotal (the shop's share is unchanged). */
  discount?: { kind: 'first_order'; amountPaise: number; percent: number; phone?: string; released?: boolean };
  orderType: 'file' | 'template';
  fileURL?: string; // Legacy: single file URL (for backward compatibility)
  fileURLs?: string[]; // Array of file URLs for multiple files
  fileType?: string; // Store the original file type (e.g., 'application/pdf', 'image/jpeg') - Legacy support
  fileTypes?: string[]; // Array of file types for multiple files (MIME types)
  printURLs?: (string | null)[]; // Print-ready PDF per file (same index as fileURLs); null until prepared
  originalFileName?: string; // Store the original file name
  originalFileNames?: string[]; // Array of original file names for multiple files
  // Template-specific fields
  templateId?: string;
  templateName?: string;
  formData?: Record<string, string | number | boolean>;
  filledDocxUrl?: string;
  filledPdfUrl?: string;
  // Legacy template data for backward compatibility
  templateData?: {
    templateType: string;
    formData: Record<string, string | number | boolean>;
    generatedPDF?: string;
  };
  printingOptions: {
    pageSize: 'A4' | 'A3' | 'Legal';
    color: 'color' | 'bw' | 'mixed';
    sided: 'single' | 'double';
    copies: number;
    pageCount?: number;
    serviceOption?: 'binding' | 'file' | 'service'; // Legacy support
    serviceOptions?: ('binding' | 'file' | 'service')[]; // Per-file service options
    pageColors?: {
      colorPages: number[]; // Array of page numbers that should be printed in color
      bwPages: number[];    // Array of page numbers that should be printed in B&W
    } | Array<{ // Per-file page colors (new format)
      colorPages: number[]; // Array of page numbers that should be printed in color
      bwPages: number[];    // Array of page numbers that should be printed in B&W
    }>;
    fileOptions?: Array<{ // Per-file printing options (new format)
      pageSize: 'A4' | 'A3' | 'Legal';
      color: 'color' | 'bw' | 'mixed';
      sided: 'single' | 'double';
      copies: number;
      pageColors?: {
        colorPages: number[];
        bwPages: number[];
      };
      // Catalogue options (src/lib/catalog.ts); absent on older orders
      product?: string;
      bindingType?: 'spiral' | 'perfect' | 'staple';
      lamination?: boolean;
      plasticFile?: boolean;
      perSheet?: number;
    }>;
  };
  paymentMethod?: 'online' | 'cod';
  paymentStatus: 'pending' | 'cod_pending' | 'completed' | 'failed' | 'refunded';
  orderStatus: 'pending' | 'processing' | 'printing' | 'printed' | 'ready_for_pickup' | 'dispatched' | 'delivered' | 'completed';
  status: 'pending_payment' | 'pending_cod_approval' | 'paid' | 'processing' | 'printing' | 'printed' | 'ready_for_pickup' | 'dispatched' | 'delivered' | 'completed' | 'cancelled' | 'refunded';
  cod?: {
    cashFee?: number;
    approvedAt?: Date;
    approvedBy?: string;
    rejectedAt?: Date;
    rejectedReason?: string;
    cashCollectedAt?: Date;
    cashCollectedBy?: string;
    qrVerifiedAt?: Date;
    qrVerifiedByEmail?: string;
    noShowMarkedAt?: Date;
  };
  amount: number; // rupees, subtotal before the processing fee (what admin views show)
  // Set by checkout: Payment.referenceId of the current payment attempt
  paymentRef?: string;
  // Idempotency key of the checkout request that created this order
  checkoutKey?: string;
  /** The chat (Conversation.conversationId) the order was placed from; its updates are posted there. */
  chatConversationId?: string;
  // Short lock while /api/orders/[id]/pay creates a link
  payLockUntil?: Date;
  // When the customer was told the shop hasn't accepted yet (refund now / keep waiting)
  shopDelayNotifiedAt?: Date;
  // Price breakdown computed by the server at checkout (rupees)
  pricing?: {
    subtotal: number;
    fee: number;
    total: number;
    delivery: number;
    discount?: number; // rupees, platform discount taken off the subtotal
    files: Array<{ name: string; pages: number; colorPages: number; bwPages: number; amount: number }>;
    partnerPricing: boolean;
  };
  amountPaid?: number; // rupees actually captured
  paidAt?: Date;
  deliveryOption: {
    type: 'pickup' | 'delivery';
    location?: {
      lat: number;
      lng: number;
      address: string;
    };
    distance?: number;
    deliveryCharge?: number;
    address?: string;
    city?: string;
    state?: string;
    pinCode?: string;
    landmark?: string;
    flatBuilding?: string;
    recipientName?: string;
    recipientPhone?: string;
    pickupLocationId?: string;
    partnerId?: string;
    /** The shop the customer ordered from (same as Order.shopId). */
    shopId?: string;
    partnerDeliveryPoint?: string;
    speed?: 'standard' | 'express' | 'sameday' | 'shop';
    /** Who takes it to the customer: a Shiprocket courier, or the shop's own person. */
    method?: 'courier' | 'shop';
    /** Shop delivery: the customer tells the rider this code; the shop enters it to mark the order delivered. */
    handover?: { code: string; attempts: number; verifiedAt?: Date };
    scheduledSlot?: {
      date: string;
      slotId: string;
      label: string;
      startTime: string;
      endTime: string;
      target: 'store' | 'pickup_point';
    };
    pickupLocation?: {
      _id: string;
      name: string;
      address: string;
      lat: number;
      lng: number;
      contactPerson?: string;
      contactPhone?: string;
      operatingHours?: string;
      gmapLink?: string;
    };
  };
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  // Monetization split for paid templates
  templatePrice?: number; // Price charged for using the template (if any)
  templateCommissionPercent?: number; // Website share percentage at time of order
  creatorShareAmount?: number; // Amount to be paid out to creator (INR)
  platformShareAmount?: number; // Platform earnings for this order (INR)
  templateCreatorUserId?: string; // Reference to template creator user ID (string for simplicity)
  expectedDate?: Date;
  deliveryNumber?: string; // Format: {LETTER}{YYYYMMDD}{PRINTER_INDEX}
  printedAt?: Date; // When printing was completed
  // Shiprocket delivery tracking fields
  shiprocket?: {
    orderId?: number;        // Shiprocket's order ID
    shipmentId?: number;     // Shiprocket's shipment ID
    awbCode?: string;        // Tracking number (Air Waybill)
    courierName?: string;    // Assigned courier name
    trackingUrl?: string;    // Direct tracking URL
    status?: string;         // Latest Shiprocket status string
    lastTrackedAt?: Date;    // When we last fetched tracking info
    bookingStartedAt?: Date; // lock while a booking request is in flight
    bookedBy?: string;       // 'partner:<id>' or 'admin:<email>'
  };
  // QR dispatch verification fields
  verificationOtp?: string;       // 6-digit OTP for dispatch verification
  otpExpiresAt?: Date;            // OTP expiry time
  deliveryVerifiedAt?: Date;      // When delivery was verified/confirmed
  deliveryVerifiedBy?: string;    // Email of person who verified delivery
  partnerId?: string;             // Reference to the Partner handling this order
  shopId?: string;                // The partner's shop that prints it (src/models/Shop.ts); absent on older orders
  createdAt: Date;
  updatedAt: Date;
}

const orderSchema = new mongoose.Schema<IOrder>({
  orderId: {
    type: String,
    required: false, // Will be auto-generated by pre-save hook
    unique: true,
  },
  customerInfo: {
    name: { type: String, required: true },
    phone: { type: String, required: true },
    email: { type: String, required: true },
  },
  userId: { type: String, required: false },
  deletedUser: { type: Boolean },
  contactEmail: { type: String, required: false },
  guest: { type: Boolean },
  guestAccess: {
    name: String,
    phone: String,
    email: String,
    tokenHash: String,
    tokenSealed: String,
    pickupCode: String,
    claimedAt: Date,
  },
  discount: {
    kind: { type: String, enum: ['first_order'] },
    amountPaise: { type: Number, min: 0 },
    percent: Number,
    phone: String,
    released: Boolean,
  },
  orderType: {
    type: String,
    enum: ['file', 'template'],
    required: true,
  },
  fileURL: String, // Legacy: single file URL (for backward compatibility)
  fileURLs: [String], // Array of file URLs for multiple files
  fileType: String, // Legacy support
  fileTypes: [String], // Array of file types for multiple files (MIME types)
  printURLs: [String], // Print-ready PDF per file, see src/lib/uploads/printReady.ts
  originalFileName: String, // Legacy: single file name (for backward compatibility)
  originalFileNames: [String], // Array of original file names for multiple files
  // Template-specific fields
  templateId: String,
  templateName: String,
  formData: mongoose.Schema.Types.Mixed,
  filledDocxUrl: String,
  filledPdfUrl: String,
  // Legacy template data for backward compatibility
  templateData: {
    templateType: String,
    formData: mongoose.Schema.Types.Mixed,
    generatedPDF: String,
  },
  printingOptions: {
    pageSize: {
      type: String,
      enum: ['A4', 'A3', 'Legal'],
      required: true,
    },
    color: {
      type: String,
      enum: ['color', 'bw', 'mixed'],
      required: true,
    },
    sided: {
      type: String,
      enum: ['single', 'double'],
      required: true,
    },
    copies: {
      type: Number,
      required: true,
      min: 1,
    },
    pageCount: {
      type: Number,
      default: 1,
    },
    serviceOption: {
      type: String,
      enum: ['binding', 'file', 'service'],
    },
    serviceOptions: {
      type: [String],
      enum: ['binding', 'file', 'service'],
    },
    pageColors: {
      type: mongoose.Schema.Types.Mixed, // Support both single object and array format
      // Can be:
      // 1. Single object: { colorPages: [Number], bwPages: [Number] } (legacy)
      // 2. Array: [{ colorPages: [Number], bwPages: [Number] }, ...] (per-file)
    },
    fileOptions: {
      type: mongoose.Schema.Types.Mixed, // Per-file printing options array
      // Array of objects: [{ pageSize, color, sided, copies, pageColors? }, ...]
    },
  },
  paymentMethod: {
    type: String,
    enum: ['online', 'cod'],
    default: 'online',
  },
  paymentStatus: {
    type: String,
    enum: ['pending', 'cod_pending', 'completed', 'failed', 'refunded'],
    default: 'pending',
  },
  orderStatus: {
    type: String,
    enum: ['pending', 'processing', 'printing', 'printed', 'ready_for_pickup', 'dispatched', 'delivered', 'completed'],
    default: 'pending',
  },
  status: {
    type: String,
    enum: ['pending_payment', 'pending_cod_approval', 'paid', 'processing', 'printing', 'printed', 'ready_for_pickup', 'dispatched', 'delivered', 'completed', 'cancelled', 'refunded'],
    default: 'pending_payment',
  },
  cod: {
    cashFee: Number,
    approvedAt: Date,
    approvedBy: String,
    rejectedAt: Date,
    rejectedReason: String,
    cashCollectedAt: Date,
    cashCollectedBy: String,
    qrVerifiedAt: Date,
    qrVerifiedByEmail: String,
    noShowMarkedAt: Date,
  },
  amount: {
    type: Number,
    required: true,
  },
  paymentRef: String,
  checkoutKey: String,
  chatConversationId: { type: String, index: { sparse: true } },
  payLockUntil: Date,
  shopDelayNotifiedAt: Date,
  pricing: {
    subtotal: Number,
    fee: Number,
    total: Number,
    delivery: Number,
    discount: Number,
    files: [{ _id: false, name: String, pages: Number, colorPages: Number, bwPages: Number, amount: Number }],
    partnerPricing: Boolean,
  },
  amountPaid: Number,
  paidAt: Date,
  deliveryOption: {
    type: {
      type: String,
      enum: ['pickup', 'delivery'],
      required: true,
      default: 'pickup'
    },
    pickupLocationId: String,
    partnerId: String,
    shopId: String,
    partnerDeliveryPoint: String,
    speed: { type: String, enum: ['standard', 'express', 'sameday', 'shop'] },
    method: { type: String, enum: ['courier', 'shop'] },
    handover: { code: String, attempts: Number, verifiedAt: Date },
    scheduledSlot: {
      _id: false,
      date: String,
      slotId: String,
      label: String,
      startTime: String,
      endTime: String,
      target: { type: String, enum: ['store', 'pickup_point'] },
    },
    pickupLocation: {
      _id: String,
      name: String,
      address: String,
      lat: Number,
      lng: Number,
      contactPerson: String,
      contactPhone: String,
      operatingHours: String,
      gmapLink: String
    },
    location: {
      lat: Number,
      lng: Number,
      address: String
    },
    distance: Number,
    deliveryCharge: Number,
    address: String,
    city: String,
    state: String,
    pinCode: String,
    landmark: String,
    flatBuilding: String,
    recipientName: String,
    recipientPhone: String
  },
  razorpayOrderId: String,
  razorpayPaymentId: String,
  templatePrice: {
    type: Number,
    required: false,
    min: 0,
  },
  templateCommissionPercent: {
    type: Number,
    required: false,
    min: 0,
    max: 50,
  },
  creatorShareAmount: {
    type: Number,
    required: false,
    min: 0,
  },
  platformShareAmount: {
    type: Number,
    required: false,
    min: 0,
  },
  templateCreatorUserId: {
    type: String,
    required: false,
  },
  expectedDate: {
    type: Date,
    validate: {
      validator: function (value: Date) {
        if (!value) return true; // Optional field
        const today = new Date();
        today.setHours(0, 0, 0, 0); // Reset time to start of day
        return value >= today; // Must be today or later
      },
      message: 'Expected delivery date must be today or later'
    }
  },
  deliveryNumber: String, // Format: {LETTER}{YYYYMMDD}{PRINTER_INDEX}
  printedAt: Date, // When printing was completed
  // Shiprocket delivery tracking
  shiprocket: {
    orderId: Number,
    shipmentId: Number,
    awbCode: String,
    courierName: String,
    trackingUrl: String,
    status: String,
    lastTrackedAt: Date,
    bookingStartedAt: Date,
    bookedBy: String,
  },
  // QR dispatch verification
  verificationOtp: String,
  otpExpiresAt: Date,
  deliveryVerifiedAt: Date,
  deliveryVerifiedBy: String,
  partnerId: {
    type: String,
    required: false,
    index: true
  },
  shopId: { type: String, required: false },
}, {
  timestamps: true,
});

// Query indexes. Payment paths look orders up by Razorpay ids; dashboards list by
// customer and by partner. Not unique yet: existing data may contain duplicates
// (Phase 2 migration checks and then makes the payment ids unique).
orderSchema.index({ razorpayOrderId: 1 }, { sparse: true });
orderSchema.index({ razorpayPaymentId: 1 }, { sparse: true });
orderSchema.index({ 'customerInfo.email': 1, createdAt: -1 });
orderSchema.index({ partnerId: 1, status: 1 });
orderSchema.index({ 'deliveryOption.partnerId': 1, status: 1 });
orderSchema.index({ paymentStatus: 1, createdAt: 1 });
orderSchema.index({ paymentRef: 1 }, { sparse: true });
// Linking guest orders to an account later (by verified email), and the discount phone check
orderSchema.index({ 'guestAccess.email': 1 }, { partialFilterExpression: { guest: true } });
orderSchema.index({ 'discount.phone': 1 }, { partialFilterExpression: { 'discount.kind': 'first_order' } });
// One order per checkout request (double clicks and retries return the same order)
orderSchema.index(
  { 'customerInfo.email': 1, checkoutKey: 1 },
  { unique: true, partialFilterExpression: { checkoutKey: { $type: 'string' } } }
);

// Generate order ID before saving
orderSchema.pre('save', async function () {
  if (this.isNew && !this.orderId) {
    let attempts = 0;
    const maxAttempts = 10;

    while (attempts < maxAttempts) {
      try {
        // Use timestamp + random number for better uniqueness
        const timestamp = Date.now().toString().slice(-6);
        const random = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
        const candidateOrderId = `ORD${timestamp}${random}`;

        // Check if this orderId already exists
        const existingOrder = await mongoose.model('Order').findOne({ orderId: candidateOrderId });

        if (!existingOrder) {
          this.orderId = candidateOrderId;
          break;
        }

        attempts++;
      } catch (error) {
        console.error('Error generating order ID:', error);
        attempts++;
      }
    }

    // Fallback to UUID if all attempts fail
    if (!this.orderId) {
      const { v4: uuidv4 } = await import('uuid');
      this.orderId = `ORD${uuidv4().replace(/-/g, '').substring(0, 10).toUpperCase()}`;
    }
  }
});

export default mongoose.models.Order || mongoose.model<IOrder>('Order', orderSchema);
