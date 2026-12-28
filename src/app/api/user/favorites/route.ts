import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/authz';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';

export async function GET(request: NextRequest) {
  try {
    // Web session or customer app bearer token
    const authUser = await requireUser(request);
    if (authUser instanceof NextResponse) return authUser;

    await connectDB();

    const user = await User.findOne({ email: authUser.email.toLowerCase() });
    if (!user) {
      return NextResponse.json(
        { success: false, error: 'User not found' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      favoriteTemplateIds: user.favoriteTemplateIds || []
    });

  } catch (error) {
    console.error('Error fetching favorites:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch favorites' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    // Web session or customer app bearer token
    const authUser = await requireUser(request);
    if (authUser instanceof NextResponse) return authUser;

    const body = await request.json();
    const { templateId } = body;

    if (!templateId) {
      return NextResponse.json(
        { success: false, error: 'Template ID is required' },
        { status: 400 }
      );
    }

    await connectDB();

    const user = await User.findOne({ email: authUser.email.toLowerCase() });
    if (!user) {
      return NextResponse.json(
        { success: false, error: 'User not found' },
        { status: 404 }
      );
    }

    // Initialize favoriteTemplateIds if it doesn't exist
    if (!user.favoriteTemplateIds) {
      user.favoriteTemplateIds = [];
    }

    // Add template ID if not already in favorites
    if (!user.favoriteTemplateIds.includes(templateId)) {
      user.favoriteTemplateIds.push(templateId);
      await user.save();
    }

    return NextResponse.json({
      success: true,
      message: 'Template added to favorites',
      favoriteTemplateIds: user.favoriteTemplateIds
    });

  } catch (error) {
    console.error('Error adding favorite:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to add favorite' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    // Web session or customer app bearer token
    const authUser = await requireUser(request);
    if (authUser instanceof NextResponse) return authUser;

    const body = await request.json();
    const { templateId } = body;

    if (!templateId) {
      return NextResponse.json(
        { success: false, error: 'Template ID is required' },
        { status: 400 }
      );
    }

    await connectDB();

    const user = await User.findOne({ email: authUser.email.toLowerCase() });
    if (!user) {
      return NextResponse.json(
        { success: false, error: 'User not found' },
        { status: 404 }
      );
    }

    // Initialize favoriteTemplateIds if it doesn't exist
    if (!user.favoriteTemplateIds) {
      user.favoriteTemplateIds = [];
    }

    // Remove template ID from favorites
    user.favoriteTemplateIds = user.favoriteTemplateIds.filter((id: string) => id !== templateId);
    await user.save();

    return NextResponse.json({
      success: true,
      message: 'Template removed from favorites',
      favoriteTemplateIds: user.favoriteTemplateIds
    });

  } catch (error) {
    console.error('Error removing favorite:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to remove favorite' },
      { status: 500 }
    );
  }
}

