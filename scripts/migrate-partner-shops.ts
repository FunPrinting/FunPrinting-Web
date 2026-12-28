#!/usr/bin/env node
/**
 * Gives every partner its first shop (src/models/Shop.ts) and points existing devices,
 * active print jobs and open orders of single-shop partners at it.
 *
 *   npx ts-node scripts/migrate-partner-shops.ts           # dry run: prints what it would do
 *   npx ts-node scripts/migrate-partner-shops.ts --apply   # writes
 *
 * Idempotent: partners that already have a shop are skipped, and only missing shopIds
 * are set. The app works before this runs too: getShopsForPartner
 * (src/lib/shops/service.ts) creates shop 1 the same way the first time it is needed.
 *
 * Uses MONGODB_URI (environment, .env.local or .env). Check which database that is
 * before running with --apply.
 */
import mongoose from 'mongoose';
import connectDB from './lib/db';
import { migratePartnerShops } from '../src/lib/shops/migration';

async function main() {
  const apply = process.argv.includes('--apply');
  await connectDB();
  console.log(`Database: ${mongoose.connection.name}${apply ? '' : ' (dry run, nothing is written; pass --apply to write)'}`);
  const report = await migratePartnerShops({ apply, log: (line) => console.log(line) });
  console.log(JSON.stringify(report, null, 2));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
