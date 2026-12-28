import mongoose, { Schema } from 'mongoose';
// Relative import: scripts/migrate-partner-shops.ts loads this model under plain ts-node
import { generateShopCode } from '../lib/shops/code';

/**
 * A physical place of a partner with printers. A partner has one or more shops
 * (and, separately, Partner.deliveryPoints where orders are handed over).
 *
 * - Prices are shared across the partner (Partner.pricing).
 * - Services are switched on and off per shop, but a shop can only offer what the
 *   partner offers: the effective services are the intersection
 *   (effectiveShopServices in src/lib/catalog.ts). A section or flag missing from
 *   `services` means "same as the partner".
 * - Each partner device belongs to one shop (PartnerDevice.shopId) and only prints
 *   that shop's jobs (claimJob in src/lib/jobs/service.ts).
 * - `code` is the shop's public id in its QR link https://<web>/s/<code>.
 */
export interface IShop {
  _id: mongoose.Types.ObjectId;
  partnerId: string;
  name: string;
  code: string;
  location?: { type: 'Point'; coordinates: [number, number] }; // [lng, lat]
  address?: { street?: string; city?: string; state?: string; zipCode?: string };
  phone?: string;
  /** Partial servicesOffered (see src/lib/catalog.ts ServicesOffered). */
  services?: Record<string, unknown>;
  openHours?: string;
  isActive: boolean;
  /** Set on the first shop created from the partner profile (migration or lazy fallback); one per partner. */
  autoCreated?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const shopSchema = new Schema<IShop>(
  {
    partnerId: { type: String, required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    code: { type: String, required: true, unique: true },
    location: {
      type: new Schema({ type: { type: String, enum: ['Point'], default: 'Point' }, coordinates: { type: [Number] } }, { _id: false }),
      default: undefined,
    },
    address: { street: String, city: String, state: String, zipCode: String },
    phone: { type: String, maxlength: 30 },
    services: { type: Schema.Types.Mixed, default: undefined },
    openHours: { type: String, maxlength: 300 },
    isActive: { type: Boolean, default: true },
    autoCreated: { type: Boolean },
  },
  { timestamps: true, collection: 'shops' }
);

shopSchema.index({ location: '2dsphere' }, { sparse: true });
shopSchema.index({ partnerId: 1, isActive: 1 });
// At most one auto-created shop per partner, so two requests racing the lazy fallback can't create two
shopSchema.index({ partnerId: 1, autoCreated: 1 }, { unique: true, name: 'one_auto_shop_per_partner', partialFilterExpression: { autoCreated: true } });

const Shop = (mongoose.models.Shop as mongoose.Model<IShop>) || mongoose.model<IShop>('Shop', shopSchema);
export default Shop;

const isDuplicate = (error: unknown, key: string) =>
  (error as { code?: number }).code === 11000 && Boolean((error as { keyPattern?: Record<string, unknown> }).keyPattern?.[key] ?? String((error as Error).message).includes(key));

/** Creates a shop with a fresh code, retrying when the code is already taken. */
export async function createShopWithCode(data: Omit<Partial<IShop>, 'code' | '_id'> & { partnerId: string; name: string }, attempts = 8): Promise<IShop> {
  for (let i = 0; ; i++) {
    try {
      return (await Shop.create({ ...data, code: generateShopCode() })).toObject();
    } catch (error) {
      if (i < attempts - 1 && isDuplicate(error, 'code')) continue;
      throw error;
    }
  }
}
