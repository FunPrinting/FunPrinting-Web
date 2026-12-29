import 'server-only';
import { NextResponse } from 'next/server';
import type { Logger } from 'pino';
import { z } from 'zod';
import { AppSignInError } from '@/lib/appSignIn/service';
import { AuthKvUnavailableError } from '@/lib/authKv';
import { OtpConfigError } from '@/lib/otp-store';

export const NO_STORE = { 'Cache-Control': 'no-store' };

/** Fields every app sign-in request has. */
export const appFields = {
  app: z.enum(['customer', 'partner']),
  platform: z.enum(['android', 'ios', 'desktop']),
  deviceName: z.string().trim().max(100).optional(),
  appVersion: z.string().trim().max(40).optional(),
};

/** { success: false, code, error } (CampusFleet style). */
export function signInError(status: number, code: string, error: string, extra: Record<string, unknown> = {}): NextResponse {
  return NextResponse.json({ success: false, code, error, ...extra }, { status, headers: NO_STORE });
}

export function invalidRequest(message = 'The request is missing a required field or has an invalid value.'): NextResponse {
  return signInError(400, 'invalid_request', message);
}

/** Known errors keep their code; anything else is a 503 without detail (logged). */
export function appSignInErrorResponse(error: unknown, log: Pick<Logger, 'error'>, what: string): NextResponse {
  if (error instanceof AppSignInError) return signInError(error.status, error.code, error.message, error.extra);
  if (error instanceof AuthKvUnavailableError || error instanceof OtpConfigError) {
    log.error({ err: error }, `${what}: not configured`);
    return signInError(503, 'not_configured', 'Sign-in is not set up on the server yet.');
  }
  log.error({ err: error }, what);
  return signInError(503, 'server_error', 'Sign-in is temporarily unavailable. Try again shortly.');
}
