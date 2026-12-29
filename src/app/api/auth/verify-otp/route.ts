import { NextRequest, NextResponse } from 'next/server';
import { verifyOtp } from '@/lib/otp-store';
import { otpVerifyRateLimit, checkRateLimit, getClientIdentifier } from '@/lib/ratelimit';

/**
 * POST /api/auth/verify-otp { email, otp } — checks a website email-verification code
 * (sent by /api/auth/send-otp without `purpose`). App sign-in codes are checked by
 * /api/mobile/auth/verify-otp instead.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const otp = body?.otp != null ? String(body.otp).trim() : '';

    if (!email || !otp) {
      return NextResponse.json(
        { success: false, error: 'Email and OTP are required' },
        { status: 400 }
      );
    }

    // Rate limit verify attempts by IP and by email
    const ipLimited = await checkRateLimit(otpVerifyRateLimit, `ip:${getClientIdentifier(request)}`, { failClosed: true });
    if (ipLimited) return ipLimited;
    const emailLimited = await checkRateLimit(otpVerifyRateLimit, `email:${email}`, { failClosed: true });
    if (emailLimited) return emailLimited;

    const result = await verifyOtp(email, otp, 'verify');
    if (!result.ok) {
      if (result.reason === 'too_many_attempts') {
        return NextResponse.json(
          { success: false, error: 'Too many incorrect attempts. Please request a new OTP.' },
          { status: 429 }
        );
      }
      if (result.reason === 'not_found') {
        return NextResponse.json(
          { success: false, error: 'OTP expired or not found. Please request a new one.' },
          { status: 400 }
        );
      }
      return NextResponse.json(
        { success: false, error: 'Invalid OTP. Please check and try again.' },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Email verified successfully',
    });
  } catch (error) {
    console.error('Error verifying OTP:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to verify OTP' },
      { status: 500 }
    );
  }
}
