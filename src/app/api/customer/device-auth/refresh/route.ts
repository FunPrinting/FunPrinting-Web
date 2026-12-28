import { NextRequest } from 'next/server';
import { z } from 'zod';
import { withRequestLogger } from '@/lib/logger';
import { checkRateLimit, customerDeviceAuthRateLimit, getClientIdentifier } from '@/lib/ratelimit';
import { refreshCustomerTokens } from '@/lib/customerAuth/service';
import { customerAuthErrorResponse, invalidRequest, tokenResponse } from '@/lib/customerAuth/http';

export const runtime = 'nodejs';

const bodySchema = z.object({
  refreshToken: z.string().min(20).max(200),
  appVersion: z.string().trim().max(40).optional(),
});

/**
 * POST /api/customer/device-auth/refresh { refreshToken, appVersion? } → same body as /token.
 *
 * The refresh token changes on every call; keep only the newest one.
 * - 409 refresh_in_progress: the token was rotated less than 60 s ago (a retry); use the newest one.
 * - 401 invalid_grant: signed out (expired, revoked, or an old token reused after 60 s,
 *   which also revokes the device). Sign in again.
 */
export async function POST(request: NextRequest) {
  const ip = getClientIdentifier(request);
  const limited = await checkRateLimit(customerDeviceAuthRateLimit, `customer-refresh:${ip}`);
  if (limited) return limited;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidRequest();
  try {
    return tokenResponse(await refreshCustomerTokens(parsed.data.refreshToken, ip, parsed.data.appVersion));
  } catch (error) {
    return customerAuthErrorResponse(error, withRequestLogger(request), 'customer token refresh failed');
  }
}
