import { NextRequest } from 'next/server';
import { z } from 'zod';
import { withRequestLogger } from '@/lib/logger';
import { checkRateLimit, customerDeviceAuthRateLimit, getClientIdentifier } from '@/lib/ratelimit';
import { exchangeCustomerCode } from '@/lib/customerAuth/service';
import { customerAuthErrorResponse, invalidRequest, tokenResponse } from '@/lib/customerAuth/http';

export const runtime = 'nodejs';

const bodySchema = z.object({
  code: z.string().min(10).max(100),
  code_verifier: z.string().min(43).max(128),
  deviceName: z.string().trim().max(100).optional(),
  platform: z.string().trim().max(20).optional(),
  appVersion: z.string().trim().max(40).optional(),
});

/**
 * POST /api/customer/device-auth/token { code, code_verifier, deviceName?, platform?, appVersion? }
 * → { accessToken, tokenType, expiresIn: 900, refreshToken, refreshTokenExpiresAt, deviceId, user: { id, email, name } }
 *
 * Errors: { error: 'invalid_request' | 'invalid_grant' | 'server_error', error_description }.
 */
export async function POST(request: NextRequest) {
  const ip = getClientIdentifier(request);
  const limited = await checkRateLimit(customerDeviceAuthRateLimit, `customer-token:${ip}`);
  if (limited) return limited;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidRequest();
  const body = parsed.data;
  try {
    const pair = await exchangeCustomerCode({
      code: body.code,
      verifier: body.code_verifier,
      deviceName: body.deviceName,
      platform: body.platform,
      appVersion: body.appVersion,
      ip,
    });
    return tokenResponse(pair);
  } catch (error) {
    return customerAuthErrorResponse(error, withRequestLogger(request), 'customer token exchange failed');
  }
}
