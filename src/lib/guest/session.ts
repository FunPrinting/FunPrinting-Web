import 'server-only';
import crypto from 'crypto';
import type { NextRequest, NextResponse } from 'next/server';
/**
 * Signed-out uploads: the browser gets a random id in an httpOnly cookie, and its upload
 * receipts are issued to `guest:<id>`. Checkout accepts receipts of the signed-in account
 * and of this browser's guest id (so files uploaded before signing in still count).
 */
export const GUEST_COOKIE = 'fp_guest';
export function readGuestId(request: NextRequest): string | null {
  const v = request.cookies.get(GUEST_COOKIE)?.value;
  return v && /^[A-Za-z0-9_-]{16,64}$/.test(v) ? v : null;
}
export function newGuestId(): string {
  return crypto.randomBytes(18).toString('base64url');
}
export function guestReceiptOwner(guestId: string): string {
  return `guest:${guestId}`;
}
export function setGuestCookie(response: NextResponse, guestId: string): void {
  response.cookies.set(GUEST_COOKIE, guestId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 7 * 24 * 3600,
  });
}
