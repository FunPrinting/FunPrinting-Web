import 'server-only';
import { NextResponse, type NextRequest } from 'next/server';
import { hasCustomerBearer, requirePartnerToken } from '@/lib/authz';
import { getClientIdentifier } from '@/lib/ratelimit';

/**
 * Rate-limit key for the public geo endpoints. The apps may send their bearer token: a valid
 * customer or partner token is limited per user; anything else (no token, an invalid or expired
 * one, the website) is limited per IP. A token is never required, and an invalid one is not an error.
 * Only signatures are checked here (no database lookup).
 */
export async function geoCallerKey(req: NextRequest): Promise<string> {
  const match = (req.headers.get('authorization') || '').match(/^Bearer\s+(\S+)\s*$/i);
  if (match) {
    if (hasCustomerBearer(req)) {
      try {
        const { verifyCustomerAccessToken } = await import('@/lib/customerAuth/service');
        return `user:${verifyCustomerAccessToken(match[1]).userId}`;
      } catch {
        // fall through to the IP
      }
    } else {
      const claims = requirePartnerToken(req);
      if (!(claims instanceof NextResponse)) return `partner:${claims.userId}`;
    }
  }
  return `ip:${getClientIdentifier(req)}`;
}
