import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/authz';
import { withRequestLogger } from '@/lib/logger';
import { revokeCustomerDevice, revokeCustomerDeviceByRefreshToken } from '@/lib/customerAuth/service';
import { customerAuthErrorResponse } from '@/lib/customerAuth/http';

export const runtime = 'nodejs';

/**
 * POST /api/customer/device-auth/logout — signs this app installation out (revokes the device).
 *
 * Authorization: Bearer <accessToken>. When the access token has already expired, the app
 * may instead send { refreshToken } in the body. → { success: true }
 */
export async function POST(request: NextRequest) {
  try {
    if (request.headers.get('authorization')) {
      const user = await requireUser(request);
      if (!(user instanceof NextResponse) && user.authMethod === 'customer_app' && user.deviceId) {
        await revokeCustomerDevice(user.deviceId, 'signed out from the app');
        return NextResponse.json({ success: true });
      }
      if (user instanceof NextResponse && user.status === 500) return user;
    }
    const body = await request.json().catch(() => null);
    const refreshToken = body && typeof body.refreshToken === 'string' ? body.refreshToken : '';
    if (refreshToken && (await revokeCustomerDeviceByRefreshToken(refreshToken, 'signed out from the app'))) {
      return NextResponse.json({ success: true });
    }
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  } catch (error) {
    return customerAuthErrorResponse(error, withRequestLogger(request), 'customer logout failed');
  }
}
