/**
 * Core of scripts/migrate-partner-shops.ts (kept here so a vitest integration test can
 * run it against the in-memory database).
 *
 * For every partner without a shop: create shop 1 from the partner profile
 * (firstShopFromPartner). Then, for every partner with exactly one active shop, set
 * shopId where it is missing on the partner's devices, active print jobs and open orders.
 *
 * Dry run unless `apply` is true: a dry run only reads and reports. Safe to run again:
 * partners that have a shop are skipped and only missing shopIds are set.
 *
 * Relative imports only: the script runs under plain ts-node (no `@/` alias).
 */
import mongoose from 'mongoose';
import Shop, { createShopWithCode } from '../../models/Shop';
import { ACTIVE_JOB_STATUSES } from '../../models/PrintJob';
import { firstShopFromPartner, type PartnerForFirstShop } from './firstShop';

/** Order statuses after which an order no longer moves (not given a shopId). */
export const CLOSED_ORDER_STATUSES = ['completed', 'delivered', 'cancelled', 'refunded'];

export interface MigrationReport {
  apply: boolean;
  partners: number;
  shopsCreated: number;
  /** Partners skipped because they already have a shop. */
  partnersWithShops: number;
  devicesUpdated: number;
  jobsUpdated: number;
  ordersUpdated: number;
  /** Partners with several active shops: their devices and jobs are left for the owner to assign. */
  multiShopPartners: string[];
}

export async function migratePartnerShops({ apply = false, log = () => undefined }: { apply?: boolean; log?: (line: string) => void } = {}): Promise<MigrationReport> {
  const db = mongoose.connection;
  const report: MigrationReport = { apply, partners: 0, shopsCreated: 0, partnersWithShops: 0, devicesUpdated: 0, jobsUpdated: 0, ordersUpdated: 0, multiShopPartners: [] };
  if (apply) await Shop.createIndexes();
  const partners = await db
    .collection('partners')
    .find({}, { projection: { businessName: 1, location: 1, address: 1, phoneNumbers: 1 } })
    .toArray();
  report.partners = partners.length;
  const tag = apply ? '' : '[dry run] ';

  for (const partner of partners as unknown as PartnerForFirstShop[]) {
    const partnerId = String(partner._id);
    let active: Array<{ _id: unknown; name: string }> = await Shop.find({ partnerId, isActive: true }).select('_id name').lean<Array<{ _id: unknown; name: string }>>();
    const any = active.length || (await Shop.exists({ partnerId }));
    if (any) {
      report.partnersWithShops += 1;
    } else {
      const data = firstShopFromPartner(partner);
      log(`${tag}partner ${partnerId} (${data.name}): create shop 1${data.location ? '' : ' (no location on the profile)'}`);
      report.shopsCreated += 1;
      if (apply) {
        try {
          const shop = await createShopWithCode(data);
          log(`  created shop ${shop.code} (${String(shop._id)})`);
          active = [{ _id: shop._id, name: shop.name }];
        } catch (error) {
          // Created meanwhile by the app's lazy fallback (one auto-created shop per partner)
          if ((error as { code?: number }).code !== 11000) throw error;
          report.shopsCreated -= 1;
          active = await Shop.find({ partnerId, isActive: true }).select('_id name').lean<Array<{ _id: unknown; name: string }>>();
        }
      } else {
        // What the apply run would do next: the partner would have exactly this one shop
        active = [{ _id: new mongoose.Types.ObjectId(), name: data.name }];
      }
    }

    if (active.length > 1) {
      report.multiShopPartners.push(partnerId);
      continue;
    }
    if (active.length !== 1) continue;
    const shopId = String(active[0]._id);
    const missing = { $in: [null, ''] };
    const devices = { partnerId, shopId: missing };
    const jobs = { partnerId, status: { $in: ACTIVE_JOB_STATUSES }, shopId: missing };
    const orders = { $or: [{ partnerId }, { 'deliveryOption.partnerId': partnerId }], status: { $nin: CLOSED_ORDER_STATUSES }, shopId: missing };
    if (apply) {
      const [d, j, o] = await Promise.all([
        db.collection('partner_devices').updateMany(devices, { $set: { shopId } }),
        db.collection('print_jobs').updateMany(jobs, { $set: { shopId } }),
        db.collection('orders').updateMany(orders, { $set: { shopId } }),
      ]);
      report.devicesUpdated += d.modifiedCount;
      report.jobsUpdated += j.modifiedCount;
      report.ordersUpdated += o.modifiedCount;
    } else {
      const [d, j, o] = await Promise.all([
        db.collection('partner_devices').countDocuments(devices),
        db.collection('print_jobs').countDocuments(jobs),
        db.collection('orders').countDocuments(orders),
      ]);
      report.devicesUpdated += d;
      report.jobsUpdated += j;
      report.ordersUpdated += o;
      if (d || j || o) log(`${tag}partner ${partnerId}: set shopId on ${d} device(s), ${j} job(s), ${o} order(s)`);
    }
  }
  return report;
}
