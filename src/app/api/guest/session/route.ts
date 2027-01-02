import { NextRequest, NextResponse } from 'next/server';
import { newGuestId, readGuestId, setGuestCookie } from '@/lib/guest/session';
export const runtime = 'nodejs';
/**
 * POST /api/guest/session — gives a signed-out browser its guest upload id (httpOnly
 * cookie) before it uploads several files at once, so all their receipts share one owner.
 */
export async function POST(request: NextRequest) {
  const response = NextResponse.json({ success: true });
  if (!readGuestId(request)) setGuestCookie(response, newGuestId());
  return response;
}
