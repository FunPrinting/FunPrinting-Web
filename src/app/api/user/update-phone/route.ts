import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/authz';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';
import { normalisePhoneInput } from '@/lib/phoneValidation';

export async function POST(request: NextRequest) {
  try {
    // Web session or customer app bearer token
    const authUser = await requireUser(request);
    if (authUser instanceof NextResponse) return authUser;

    const body = await request.json();
    const checked = normalisePhoneInput(body?.phone);
    if (!checked.ok) {
      return NextResponse.json({ success: false, error: checked.error }, { status: 400 });
    }
    const formattedPhone = checked.phone;

    await connectDB();

    // Get user by email
    const user = await User.findOne({ email: authUser.email.toLowerCase() });
    if (!user) {
      return NextResponse.json(
        { success: false, error: 'User not found' },
        { status: 404 }
      );
    }

    // Update phone number with validated format
    user.phone = formattedPhone;
    await user.save();

    return NextResponse.json({
      success: true,
      message: 'Phone number updated successfully',
      phone: user.phone
    });

  } catch (error) {
    console.error('Error updating phone number:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to update phone number' },
      { status: 500 }
    );
  }
}

