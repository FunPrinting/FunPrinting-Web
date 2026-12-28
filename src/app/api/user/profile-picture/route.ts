import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/authz';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';
import { uploadFile } from '@/lib/storage';

export async function POST(request: NextRequest) {
  try {
    // Web session or customer app bearer token
    const authUser = await requireUser(request);
    if (authUser instanceof NextResponse) return authUser;

    const formData = await request.formData();
    const file = formData.get('file') as File;

    if (!file) {
      return NextResponse.json(
        { success: false, error: 'No file provided' },
        { status: 400 }
      );
    }

    // Validate file type
    if (!file.type.startsWith('image/')) {
      return NextResponse.json(
        { success: false, error: 'File must be an image' },
        { status: 400 }
      );
    }

    // Validate file size (5MB max)
    const maxSize = 5 * 1024 * 1024; // 5MB
    if (file.size > maxSize) {
      return NextResponse.json(
        { success: false, error: 'Image size must be less than 5MB' },
        { status: 400 }
      );
    }

    await connectDB();

    // Get user by email
    const user = await User.findOne({ email: authUser.email.toLowerCase() });
    if (!user) {
      return NextResponse.json(
        { success: false, error: 'User not found' },
        { status: 404 }
      );
    }

    // Convert file to buffer
    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    // Upload to storage
    const fileURL = await uploadFile(buffer, 'profile-pictures', file.type);

    // Update user's profile picture
    user.profilePicture = fileURL;
    await user.save();

    return NextResponse.json({
      success: true,
      profilePicture: fileURL,
      message: 'Profile picture updated successfully'
    });

  } catch (error) {
    console.error('Error uploading profile picture:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to upload profile picture' },
      { status: 500 }
    );
  }
}

