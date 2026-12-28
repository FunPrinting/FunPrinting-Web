import { NextResponse } from 'next/server';
import { assetLinks } from '@/lib/shops/appLinks';

// Read the env on each request (cached by the CDN), not frozen at build time
export const dynamic = 'force-dynamic';

/** GET /.well-known/assetlinks.json: Android App Links verification (src/lib/shops/appLinks.ts). */
export function GET() {
  return NextResponse.json(assetLinks(), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300, s-maxage=3600' } });
}
