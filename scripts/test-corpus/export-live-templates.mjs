#!/usr/bin/env node
/**
 * READ-ONLY export of the live templates' source Word files, for local testing
 * (scripts/test-corpus/live-check.mjs). Writes nothing to the database or to storage.
 *
 * Run from the FunPrinting-Web folder that has your .env.local:
 *   node --env-file=.env.local scripts/test-corpus/export-live-templates.mjs [outDir]
 *
 * Output: <outDir>/<template id>.docx and <outDir>/manifest.json
 * (id, name, isPublic, isPaid, saved placeholders). Default outDir: ../../template-export
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { MongoClient } from 'mongodb';

const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error('MONGODB_URI is not set. Run with: node --env-file=.env.local scripts/test-corpus/export-live-templates.mjs');
  process.exit(1);
}
const outDir = path.resolve(process.argv[2] || path.join(process.cwd(), '..', '..', 'template-export'));
await fs.mkdir(outDir, { recursive: true });

const client = new MongoClient(uri, { readPreference: 'secondaryPreferred' });
await client.connect();
try {
  const db = client.db();
  const collection = (await db.listCollections({ name: 'dynamictemplates' }).toArray()).length ? 'dynamictemplates' : 'dynamic_templates';
  const rows = await db
    .collection(collection)
    .find({}, { projection: { _id: 0, id: 1, name: 1, isPublic: 1, isPaid: 1, placeholders: 1, wordUrl: 1, pdfUrl: 1 } })
    .toArray();
  console.log(`Found ${rows.length} templates in "${collection}".`);
  const manifest = [];
  for (const t of rows) {
    const url = t.wordUrl || t.pdfUrl;
    const entry = { id: t.id, name: t.name, isPublic: Boolean(t.isPublic), isPaid: Boolean(t.isPaid), placeholders: t.placeholders || [], file: null, error: null };
    if (!url) {
      entry.error = 'no file URL';
    } else {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        const file = `${t.id}.docx`;
        await fs.writeFile(path.join(outDir, file), buf);
        entry.file = file;
        console.log(`  ok   ${t.name} (${(buf.length / 1024).toFixed(0)} KB)`);
      } catch (error) {
        entry.error = String(error?.message || error);
        console.log(`  FAIL ${t.name}: ${entry.error}`);
      }
    }
    manifest.push(entry);
  }
  await fs.writeFile(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`\nSaved to ${outDir}`);
} finally {
  await client.close();
}
