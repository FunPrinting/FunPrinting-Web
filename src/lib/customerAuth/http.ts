import 'server-only';
import { NextResponse } from 'next/server';
import type { Logger } from 'pino';
import { CustomerAuthError, type CustomerTokenPair } from '@/lib/customerAuth/service';

const NO_STORE = { 'Cache-Control': 'no-store' };

/** Token endpoint body: { accessToken, refreshToken, expiresIn, user, ... }. Never logged. */
export function tokenResponse(pair: CustomerTokenPair): NextResponse {
  return NextResponse.json(
    {
      accessToken: pair.accessToken,
      tokenType: 'Bearer',
      expiresIn: pair.expiresIn,
      refreshToken: pair.refreshToken,
      refreshTokenExpiresAt: pair.refreshTokenExpiresAt,
      deviceId: pair.deviceId,
      user: pair.user,
    },
    { headers: NO_STORE }
  );
}

/** { error: <code>, error_description: <message for the user> }; unexpected errors give no detail. */
export function customerAuthErrorResponse(error: unknown, log: Pick<Logger, 'error'>, what: string): NextResponse {
  if (error instanceof CustomerAuthError) {
    return NextResponse.json({ error: error.code, error_description: error.message }, { status: error.status, headers: NO_STORE });
  }
  log.error({ err: error }, what);
  return NextResponse.json({ error: 'server_error', error_description: 'Something went wrong. Please try again.' }, { status: 500, headers: NO_STORE });
}

export function invalidRequest(description = 'The request is missing a required field or has an invalid value.'): NextResponse {
  return NextResponse.json({ error: 'invalid_request', error_description: description }, { status: 400, headers: NO_STORE });
}
