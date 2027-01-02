/**
 * Rate limiting utilities using Upstash Ratelimit
 * Prevents abuse of expensive API endpoints (PDF generation, preview, etc.)
 */
import { Ratelimit } from '@upstash/ratelimit';
import { redis } from './jobStore';
import { NextRequest, NextResponse } from 'next/server';

/**
 * Rate limiter for document generation APIs
 * Allows 5 requests per 60 seconds per IP
 */
export const generationRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(5, '60 s'),
    prefix: 'ratelimit:generation',
    analytics: true,
});

/**
 * Rate limiter for status polling APIs
 * Allows 30 requests per 60 seconds per IP
 */
export const statusRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(30, '60 s'),
    prefix: 'ratelimit:status',
    analytics: true,
});

/**
 * Rate limiter for order creation API
 * Allows 10 requests per 60 seconds per IP
 */
export const orderCreationRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(10, '60 s'),
    prefix: 'ratelimit:order-creation',
    analytics: true,
});

/**
 * Rate limiter for Razorpay webhook
 * Allows 100 requests per 60 seconds per IP
 */
export const webhookRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(100, '60 s'),
    prefix: 'ratelimit:webhook',
    analytics: true,
});

/**
 * Rate limiter for sending email OTPs
 * Allows 5 requests per 10 minutes per key (applied to both email and IP)
 */
export const otpSendRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(5, '10 m'),
    prefix: 'ratelimit:otp-send',
    analytics: true,
});
/**
 * Rate limiter for verifying email OTPs
 * Allows 10 attempts per 10 minutes per key (applied to both email and IP)
 */
export const otpVerifyRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(10, '10 m'),
    prefix: 'ratelimit:otp-verify',
    analytics: true,
});
/**
 * Rate limiter for client error reports (POST /api/errors)
 * Allows 30 reports per 60 seconds per IP
 */
export const errorReportRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(30, '60 s'),
    analytics: false,
    prefix: 'ratelimit:error-report',
});

/**
 * Rate limiter for the contact form
 * Allows 3 messages per 10 minutes per IP
 */
export const contactRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(3, '10 m'),
    prefix: 'ratelimit:contact',
    analytics: false,
});

/**
 * Get client identifier from request (IP address or fallback)
 */
export function getClientIdentifier(request: NextRequest): string {
    const forwarded = request.headers.get('x-forwarded-for');
    const realIp = request.headers.get('x-real-ip');
    return forwarded?.split(',')[0]?.trim() || realIp || 'anonymous';
}

/**
 * Check rate limit and return 429 response if exceeded
 * Returns null if within limit, or a NextResponse if rate limited
 */
export async function checkRateLimit(
    rateLimiter: Ratelimit,
    identifier: string,
    { failClosed = false }: { failClosed?: boolean } = {}
): Promise<NextResponse | null> {
    try {
        const { success, limit, remaining, reset } = await rateLimiter.limit(identifier);

        if (!success) {
            const retryAfter = Math.ceil((reset - Date.now()) / 1000);
            return NextResponse.json(
                {
                    success: false,
                    error: 'Too many requests. Please try again later.',
                    retryAfter,
                },
                {
                    status: 429,
                    headers: {
                        'X-RateLimit-Limit': limit.toString(),
                        'X-RateLimit-Remaining': remaining.toString(),
                        'X-RateLimit-Reset': reset.toString(),
                        'Retry-After': retryAfter.toString(),
                    },
                }
            );
        }

        return null; // Within limit
    } catch (error) {
        if (failClosed) {
            // Security-sensitive limits (OTP) must not be bypassable by a Redis outage
            console.error('⚠️ Rate limit check failed, rejecting request:', error);
            return NextResponse.json(
                { success: false, error: 'Service temporarily unavailable. Please try again shortly.' },
                { status: 503, headers: { 'Retry-After': '30' } }
            );
        }
        // Other limits: allow the request through when Redis is down
        console.error('⚠️ Rate limit check failed, allowing request:', error);
        return null;
    }
}

/**
 * Rate limiter for photo sheet rendering (POST /api/photo-sheet), keyed per signed-in user
 * Allows 20 renders per 10 minutes (each one decodes up to 6 large photos)
 */
export const photoSheetRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(20, '10 m'),
    prefix: 'ratelimit:photo-sheet',
    analytics: false,
});

/**
 * Rate limiter for customer app sign-in (POST /api/customer/device-auth/{code,token,refresh}),
 * keyed per endpoint and IP. 60 requests per 10 minutes: refresh runs about every 15 minutes
 * per phone, and many phones can share one mobile-carrier IP.
 */
export const customerDeviceAuthRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(60, '10 m'),
    prefix: 'ratelimit:customer-device-auth',
    analytics: false,
});

/**
 * Rate limiters for address search and pin → address (GET /api/geo/geocode, /api/geo/reverse-geocode),
 * keyed per signed-in app user or per IP (src/lib/geo/caller.ts). Searches run on submit only;
 * reverse lookups follow pin drops, so they get a little more room.
 */
export const geocodeRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(20, '60 s'),
    prefix: 'ratelimit:geo-geocode',
    analytics: false,
});

export const reverseGeocodeRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(30, '60 s'),
    prefix: 'ratelimit:geo-reverse',
    analytics: false,
});

/**
 * Rate limiter for the app sign-in endpoints (POST /api/mobile/auth/google/{native,exchange},
 * GET /api/mobile/auth/google/start, POST /api/mobile/auth/desktop-session), keyed per
 * endpoint and IP. 30 per 10 minutes: sign-in is rare per phone, but many phones can share
 * one mobile-carrier IP. Email codes use otpVerifyRateLimit (per IP and per email).
 */
export const appSignInRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(30, '10 m'),
    prefix: 'ratelimit:app-signin',
    analytics: false,
});

/**

 * Rate limiter for the phone apps' update checks (GET /api/ota/manifest, /api/app/latest), per IP.
 * 120 per minute: apps check on every launch and many phones share one carrier IP. Fails open:
 * a Redis call slower than 1.5 s lets the request through (checkRateLimit also allows on errors).
 */
export const appUpdateRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(120, '60 s'),
    prefix: 'ratelimit:app-update',
    analytics: false,
    timeout: 1500,
    ephemeralCache: new Map(),
});
/**
 * Rate limiter for saving payout details (POST /api/partner/payout), per partner. 5 per hour:
 * each try creates or updates a Razorpay linked account and may run a bank penny drop.
 */
export const payoutRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(5, '1 h'),
    prefix: 'ratelimit:partner-payout',
    analytics: false,
});

/** Deleting an account or a shop (POST /api/account/delete, /api/partner/delete), per user: 5 per hour. */
export const accountDeleteRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(5, '1 h'),
    prefix: 'ratelimit:account-delete',
    analytics: false,
});

/** Adding people to a shop's team (POST /api/partner/team), per shop: 10 per hour. */
export const teamRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(10, '1 h'),
    prefix: 'ratelimit:partner-team',
    analytics: false,
});
/** Converter warm-up (POST /api/templates/warm), per IP: 10 per minute. Each call is one GET /health. */
export const converterWarmRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(10, '60 s'),
    prefix: 'ratelimit:converter-warm',
    analytics: false,
    timeout: 1500,
});
/** Live template preview (POST /api/templates/[id]/preview), per signed-in user: 10 per 10 minutes. */
export const templatePreviewRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(10, '10 m'),
    prefix: 'ratelimit:template-preview',
    analytics: false,
});
/** Saving creator payout details (POST /api/creator/payout), per user: 5 per hour, like the shop one. */
export const creatorPayoutRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(5, '1 h'),
    prefix: 'ratelimit:creator-payout',
    analytics: false,
});
/**
 * Rate limiter for template review writes (reviews, replies, reports), keyed per signed-in user
 * Allows 20 writes per 10 minutes
 */
export const reviewWriteRateLimit = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(20, '10 m'),
    prefix: 'ratelimit:template-review',
    analytics: false,
});
