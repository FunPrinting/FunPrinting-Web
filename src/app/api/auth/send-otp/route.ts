import { NextRequest, NextResponse } from 'next/server';
import { getMailTransporter, isMailConfigured } from '@/lib/mailer';
import { issueOtp, type OtpPurpose } from '@/lib/otp-store';
import { otpSendRateLimit, checkRateLimit, getClientIdentifier } from '@/lib/ratelimit';


export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    // 'app_signin': the code signs in to a FunPrinting app (POST /api/mobile/auth/verify-otp).
    // Unset: email verification on the website (POST /api/auth/verify-otp).
    const rawPurpose = body?.purpose;
    if (rawPurpose !== undefined && rawPurpose !== 'verify' && rawPurpose !== 'app_signin') {
      return NextResponse.json({ success: false, error: 'Invalid purpose' }, { status: 400 });
    }
    const purpose: OtpPurpose = rawPurpose === 'app_signin' ? 'app_signin' : 'verify';

    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { success: false, error: email ? 'Invalid email address' : 'Email is required' },
        { status: 400 }
      );
    }

    // Rate limit by IP and by email (5 per 10 minutes each)
    const ipLimited = await checkRateLimit(otpSendRateLimit, `ip:${getClientIdentifier(request)}`, { failClosed: true });
    if (ipLimited) return ipLimited;
    const emailLimited = await checkRateLimit(otpSendRateLimit, `email:${email}`, { failClosed: true });
    if (emailLimited) return emailLimited;

    if (!isMailConfigured()) {
      console.error('❌ send-otp: email is not configured (EMAIL_HOST_USER / EMAIL_HOST_PASSWORD missing)');
      return NextResponse.json(
        { success: false, error: 'Failed to send OTP' },
        { status: 500 }
      );
    }

    // 6-digit code; only its hash is stored (Redis, 10 minutes, 5 tries, single use)
    const otp = await issueOtp(email, purpose);
    const signIn = purpose === 'app_signin';

    // Email content
    const mailOptions = {
      from: process.env.EMAIL_USER || process.env.EMAIL_HOST_USER,
      to: email,
      subject: signIn ? 'FunPrinting - Your sign-in code' : 'Print Service - Email Verification OTP',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #333; text-align: center;">${signIn ? 'FunPrinting Sign-in' : 'Print Service Verification'}</h2>
          <div style="background: #f8f9fa; padding: 20px; border-radius: 8px; margin: 20px 0;">
            <h3 style="color: #007bff; margin: 0;">${signIn ? 'Your Sign-in Code' : 'Your Verification Code'}</h3>
            <div style="background: #fff; padding: 15px; border-radius: 5px; margin: 15px 0; text-align: center;">
              <span style="font-size: 32px; font-weight: bold; color: #333; letter-spacing: 5px;">${otp}</span>
            </div>
            <p style="color: #666; margin: 0; font-size: 14px;">
              ${signIn
                ? 'Enter this code in the FunPrinting app to sign in. It expires in 10 minutes. Never share it with anyone.'
                : 'This code will expire in 10 minutes. Please enter it on the order page to verify your email.'}
            </p>
          </div>
          <div style="text-align: center; color: #666; font-size: 12px;">
            <p>If you didn't request this code, please ignore this email.</p>
            <p>This is an automated message, please do not reply.</p>
          </div>
        </div>
      `,
    };

    // Send email
    await getMailTransporter().sendMail(mailOptions);

    return NextResponse.json({
      success: true,
      message: 'OTP sent successfully',
    });

  } catch (error) {
    console.error('Error sending OTP:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to send OTP' },
      { status: 500 }
    );
  }
}

// Cleanup is handled by the shared OTP store
