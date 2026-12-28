import { NextResponse } from 'next/server';
import { appleAppSiteAssociation } from '@/lib/shops/appLinks';

// Read the env on each request (cached by the CDN), not frozen at build time
export const dynamic = 'force-dynamic';

/**
 * GET /.well-known/apple-app-site-association: iOS Universal Links (src/lib/shops/appLinks.ts).
 * Apple requires application/json with no redirect, at this exact path (no .json).
 */
export function GET() {
  return NextResponse.json(appleAppSiteAssociation(), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300, s-maxage=3600' } });
}
