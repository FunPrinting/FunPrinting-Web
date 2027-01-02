import mongoose from 'mongoose';
import type { ScheduleSlotTemplate } from '@/lib/scheduling';
import { defaultServicesOffered } from '@/lib/catalog';
import { DEFAULT_PHOTO_PRICING } from '@/lib/payments/quote';

export interface IPartnerPayout {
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

export interface IPartner {
  _id: string;
  userId: string; // Reference to User
  businessName: string;
  /** Owner's name as entered at registration (POST /api/partner/register). */
  ownerName?: string;
  location: {
    type: 'Point';
    coordinates: [number, number]; // [longitude, latitude]
  };
  address: {
    street: string;
    city: string;
    state: string;
    zipCode: string;
  };
  phoneNumbers: string[]; // Shop contact numbers
  isActive: boolean;
  isOnline: boolean;
  supportedPrinters: Array<{
    name: string;
    isColor: boolean;
    paperSizes: string[];
  }>;
  earnings: {
    totalRevenue: number;
    pendingPayout: number;
  };
  servicesOffered: {
    printing: {
      enabled: boolean;
      maxPaperSize: 'a4' | 'a3' | 'letter' | 'legal'; // A3 printer can also print A4, Letter, Legal
      supportsColor: boolean;
      supportsBlackAndWhite: boolean;
      supportsDoubleSided: boolean;
    };
    binding: {
      enabled: boolean;
      types: {
        spiral: boolean;
        perfect: boolean;
        staple: boolean;
      };
    };
    lamination: {
      enabled: boolean;
      maxSize: 'a4' | 'a3'; // A3 laminator can also do A4
    };
    scanning: {
      enabled: boolean;
    };
    photocopying: {
      enabled: boolean;
      supportsColor: boolean;
    };
    plasticFiles: {
      enabled: boolean;
    };
    delivery: {
      enabled: boolean;
    };
    /** Photo products (src/lib/catalog.ts). Missing on old shops: all off. */
    photo?: {
      passport: boolean;
      idCard: boolean;
      miniPrints: boolean;
    };
    customServices: Array<{
      name: string;
      enabled: boolean;
      priceUnit: 'per_page' | 'per_item' | 'per_order';
    }>;
  };
  pricing: {
    printing?: {
      a4?: {
        blackAndWhite: { singleSided: number; doubleSided: number };
        color: { singleSided: number; doubleSided: number };
      };
      a3?: {
        blackAndWhite: { singleSided: number; doubleSided: number };
        color: { singleSided: number; doubleSided: number };
      };
      letter?: {
        blackAndWhite: { singleSided: number; doubleSided: number };
        color: { singleSided: number; doubleSided: number };
      };
      legal?: {
        blackAndWhite: { singleSided: number; doubleSided: number };
        color: { singleSided: number; doubleSided: number };
      };
    };
    binding?: {
      spiral?: number; // per order
      perfect?: number; // per order
      staple?: number; // per order
    } | number;
    lamination?: {
      a4: number; // per page
      a3: number; // per page
    };
    scanning?: number; // per page
    photocopying?: {
      blackAndWhite: number; // per page
      color: number; // per page
    };
    plasticFiles?: number; // per item
    photo?: {
      passportSheet: number; // per sheet
      idCardSheet: number; // per sheet
      miniPrintSheet: number; // per sheet
    };
    customServices?: Array<{
      name: string;
      price: number;
    }>;
  };
  deliveryPoints: Array<{
    name: string;
    location: {
      type: 'Point';
      coordinates: [number, number]; // [longitude, latitude]
    };
    contactNumber?: string;
    isActive: boolean;
  }>;
  scheduleSlots?: ScheduleSlotTemplate[];
  cod?: {
    enabled: boolean;
    allowAtPickupPoints: boolean;
    maxOrderAmount: number;
    cashFee: number;
  };
  aiAssistant?: {
    enabled: boolean;
    faqNotes?: string;
    autoPauseMinutes: number;
  };
  /**
   * Razorpay Route linked account id (acc_...) that gets the partner's split. Set by the
   * server from payout.linkedAccountId (src/lib/payouts/service.ts); an admin may still
   * override it. Partners never edit it.
   */
  razorpayAccountId?: string;
  /** Registered in the app/web and waiting for the first admin approval (may sign in to finish setup). */
  pendingApproval?: boolean;
  /**
   * The owner deleted the shop (docs/ACCOUNT_DELETION.md). Final: isActive stays false, userId is
   * `deleted:<partnerId>` and personal fields are gone. Kept because orders reference it.
   */
  deletedAt?: Date;
  /**
   * Where the partner's share is settled (docs/PAYOUTS.md). Masked data only: never the
   * full account number or UPI ID.
   */
  payout?: IPartnerPayout;
  /**
   * Other emails that may sign in to this shop (docs/PARTNER_TEAM.md). The owner (userId)
   * adds them; a person signs in with that email (code or Google) to prove it is theirs.
   */
  team?: Array<{ email: string; addedAt: Date }>;
  // auto: paid orders go straight to the print queue; manual: the partner accepts each order
  acceptanceMode: 'auto' | 'manual';
  /**
   * How this shop can get orders to customers' homes. Both are off by default:
   * a shop without either offers pickup only.
   * - courier: a Shiprocket courier collects parcels from the shop's address
   * - self: the shop's own person delivers within radiusKm for its own fee
   */
  delivery?: {
    courier?: {
      enabled: boolean;
      pickupName?: string; // Shiprocket pickup_location nickname, set once registered
      registeredAt?: Date;
      lastError?: string;
    };
    self?: {
      enabled: boolean;
      radiusKm: number;
      fee: number; // rupees, kept by the shop
      etaMinutes: number; // typical time from printed to delivered
    };
  };
  createdAt: Date;
  updatedAt: Date;
}

const partnerSchema = new mongoose.Schema<IPartner>({
  userId: { type: String, required: true, unique: true },
  businessName: { type: String, required: true, trim: true },
  ownerName: { type: String, trim: true, maxlength: 80 },
  location: {
    type: { type: String, enum: ['Point'], default: 'Point' },
    coordinates: { type: [Number] }, // [lng, lat]
  },
  address: {
    street: { type: String },
    city: { type: String },
    state: { type: String },
    zipCode: { type: String },
  },
  phoneNumbers: { type: [String], default: [] },
  isActive: { type: Boolean, required: true, default: true },
  isOnline: { type: Boolean, required: true, default: false },
  supportedPrinters: [{
    name: { type: String, required: true },
    isColor: { type: Boolean, required: true, default: false },
    paperSizes: [{ type: String, required: true }],
  }],
  earnings: {
    totalRevenue: { type: Number, required: true, default: 0 },
    pendingPayout: { type: Number, required: true, default: 0 },
  },
  servicesOffered: {
    type: mongoose.Schema.Types.Mixed,
    // Printing on (A4, colour and B&W, single-sided); everything else, photo products included, off
    default: defaultServicesOffered,
  },
  pricing: {
    printing: {
      a4: {
        blackAndWhite: { singleSided: { type: Number, default: 2 }, doubleSided: { type: Number, default: 3 } },
        color: { singleSided: { type: Number, default: 5 }, doubleSided: { type: Number, default: 8 } },
      },
      a3: {
        blackAndWhite: { singleSided: { type: Number, default: 4 }, doubleSided: { type: Number, default: 6 } },
        color: { singleSided: { type: Number, default: 10 }, doubleSided: { type: Number, default: 15 } },
      },
      letter: {
        blackAndWhite: { singleSided: { type: Number, default: 2 }, doubleSided: { type: Number, default: 3 } },
        color: { singleSided: { type: Number, default: 5 }, doubleSided: { type: Number, default: 8 } },
      },
      legal: {
        blackAndWhite: { singleSided: { type: Number, default: 2 }, doubleSided: { type: Number, default: 3 } },
        color: { singleSided: { type: Number, default: 5 }, doubleSided: { type: Number, default: 8 } },
      },
    },
    binding: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({ spiral: 30, perfect: 50, staple: 10 }),
    },
    lamination: {
      a4: { type: Number, default: 20 },
      a3: { type: Number, default: 40 },
    },
    scanning: { type: Number, default: 5 },
    photocopying: {
      blackAndWhite: { type: Number, default: 2 },
      color: { type: Number, default: 10 },
    },
    plasticFiles: { type: Number, default: 10 },
    // Starting prices only (DEFAULT_PHOTO_PRICING); each shop owner can change them
    photo: {
      passportSheet: { type: Number, default: DEFAULT_PHOTO_PRICING.passportSheet },
      idCardSheet: { type: Number, default: DEFAULT_PHOTO_PRICING.idCardSheet },
      miniPrintSheet: { type: Number, default: DEFAULT_PHOTO_PRICING.miniPrintSheet },
    },
    customServices: [{
      name: { type: String },
      price: { type: Number, default: 0 },
    }],
  },
  deliveryPoints: [{
    name: { type: String, required: true },
    location: {
      type: { type: String, enum: ['Point'], default: 'Point' },
      coordinates: { type: [Number], required: true }, // [lng, lat]
    },
    contactNumber: { type: String },
    isActive: { type: Boolean, default: true }
  }],
  scheduleSlots: [{
    _id: false,
    id: { type: String, required: true },
    target: { type: String, enum: ['store', 'pickup_point'], required: true },
    pickupPointName: String,
    label: String,
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    daysOfWeek: [Number],
    maxOrders: Number,
    cutoffMinutes: Number,
    isActive: { type: Boolean, default: true },
  }],
  razorpayAccountId: { type: String, required: false },
  pendingApproval: { type: Boolean },
  deletedAt: { type: Date },
  payout: {
    type: new mongoose.Schema(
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
    ),
    required: false,
  },
  team: {
    type: [new mongoose.Schema({ email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 }, addedAt: { type: Date, required: true } }, { _id: false })],
    default: undefined,
  },
  acceptanceMode: { type: String, enum: ['auto', 'manual'], default: 'auto' },
  cod: {
    enabled: { type: Boolean, default: false },
    allowAtPickupPoints: { type: Boolean, default: false },
    maxOrderAmount: { type: Number, default: 200, min: 50, max: 1000 },
    cashFee: { type: Number, default: 0, min: 0, max: 50 },
  },
  aiAssistant: {
    enabled: { type: Boolean, default: true },
    faqNotes: { type: String, maxlength: 1500, default: '' },
    autoPauseMinutes: { type: Number, default: 45, min: 5, max: 240 },
  },
  delivery: {
    courier: {
      enabled: { type: Boolean, default: false },
      pickupName: String,
      registeredAt: Date,
      lastError: String,
    },
    self: {
      enabled: { type: Boolean, default: false },
      radiusKm: { type: Number, default: 3, min: 0.5, max: 25 },
      fee: { type: Number, default: 30, min: 0, max: 1000 },
      etaMinutes: { type: Number, default: 120, min: 15, max: 24 * 60 },
    },
  },
}, {
  timestamps: true,
});

// A shop registered without a pin (POST /api/partner/register) has no location. The schema
// default { type: 'Point' } without coordinates is not GeoJSON and the 2dsphere index would
// refuse the document, so an incomplete location is left out until the shop sets its pin.
partnerSchema.pre('save', function () {
  const c = this.location?.coordinates;
  if (!Array.isArray(c) || c.length !== 2) this.set('location', undefined);
});

// Geospatial index for $near queries
partnerSchema.index({ location: '2dsphere' });
partnerSchema.index({ 'deliveryPoints.location': '2dsphere' });
// An email belongs to at most one shop's team
partnerSchema.index({ 'team.email': 1 }, { unique: true, partialFilterExpression: { 'team.email': { $exists: true } } });

export default mongoose.models.Partner || mongoose.model<IPartner>('Partner', partnerSchema);
