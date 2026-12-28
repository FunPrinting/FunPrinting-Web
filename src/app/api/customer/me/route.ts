import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/authz';
import connectDB from '@/lib/mongodb';
import User from '@/models/User';

export const runtime = 'nodejs';

/** GET /api/customer/me (customer app bearer or web session) → { id, email, name, codBlocked } */
export async function GET(request: NextRequest) {
  const auth = await requireUser(request);
  if (auth instanceof NextResponse) return auth;
  await connectDB();
  const user = /^[0-9a-fA-F]{24}$/.test(auth.id)
    ? await User.findById(auth.id).select('_id email name codBlocked').lean<{ _id: unknown; email: string; name?: string; codBlocked?: boolean } | null>()
    : await User.findOne({ email: auth.email }).select('_id email name codBlocked').lean<{ _id: unknown; email: string; name?: string; codBlocked?: boolean } | null>();
  if (!user) return NextResponse.json({ success: false, error: 'User not found' }, { status: 404 });
  return NextResponse.json(
    { id: String(user._id), email: user.email, name: user.name || '', codBlocked: Boolean(user.codBlocked) },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
