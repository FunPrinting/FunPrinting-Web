import 'server-only';
import { NextResponse, type NextRequest } from 'next/server';

/** True when the browser talks to us over https (directly or through Vercel's proxy). */
export function isHttps(request: NextRequest): boolean {
  const forwarded = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  return (forwarded || request.nextUrl.protocol.replace(':', '')) === 'https';
}

/**
 * Redirect to an app callback. `redirectUri` must already be allowlisted
 * (isAllowedAppRedirect); query values are encoded.
 */
export function appRedirect(redirectUri: string, query: Record<string, string>): NextResponse {
  const res = new NextResponse(null, { status: 302 });
  res.headers.set('Location', `${redirectUri}?${new URLSearchParams(query).toString()}`);
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('Referrer-Policy', 'no-referrer');
  return res;
}
