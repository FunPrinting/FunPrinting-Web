import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/authz';
import connectDB from '@/lib/mongodb';
import CreatorEarning from '@/models/CreatorEarning';

/** Earnings that may still be paid by hand. */
const OWED = ['pending', 'failed'];

/** 404/400 response for an earning that is not owed. */
async function notOwed(earningId: unknown) {
  const current = await CreatorEarning.findById(earningId).select('status').lean<{ status: string } | null>();
  if (!current) {
    return NextResponse.json({ success: false, error: 'Earning not found' }, { status: 404 });
  }
  const error =
    current.status === 'paid'
      ? 'Earning already paid'
      : current.status === 'transferred'
        ? 'This earning was sent to the creator by Razorpay Route'
        : current.status === 'processing'
          ? 'Earning is already being processed'
          : `Earning is ${current.status}; it can't be paid`;
  return NextResponse.json({ success: false, error }, { status: 400 });
}

/**
 * POST /api/admin/creator-earnings/process { earningId, markAsPaid: true, transactionId? }
 *
 * Creators with payout details are paid by Razorpay Route at the sale (docs/PAYOUTS.md);
 * their earnings are `transferred`. The rest stay `pending` and the admin pays them by
 * hand (bank/UPI), then marks them paid here. There is no automatic payout from this route.
 */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin();
  if (auth instanceof NextResponse) return auth;
  try {
    await connectDB();
    const body = await request.json().catch(() => ({}));
    const { earningId, markAsPaid, transactionId } = body ?? {};
    if (!markAsPaid) {
      return NextResponse.json(
        { success: false, error: 'Automatic payouts happen through Razorpay Route at the sale. Pay other creators by hand, then mark the earning as paid.' },
        { status: 400 }
      );
    }
    if (!earningId || typeof earningId !== 'string') {
      return NextResponse.json({ success: false, error: 'Earning ID is required' }, { status: 400 });
    }
    // Only an earning still owed can be marked: never one cancelled by a refund, one
    // already paid, or one sent by Route
    const earning = await CreatorEarning.findOneAndUpdate(
      { _id: earningId, status: { $in: OWED } },
      {
        $set: {
          status: 'paid',
          notes: transactionId ? `Manual payout - Transaction ID: ${String(transactionId).slice(0, 100)}` : 'Manual payout completed',
        },
      },
      { new: true }
    );
    if (!earning) return notOwed(earningId);
    return NextResponse.json({ success: true, message: 'Marked as paid successfully' });
  } catch (error) {
    console.error('Error marking payout as paid:', error);
    return NextResponse.json({ success: false, error: 'Failed to update the earning' }, { status: 500 });
  }
}
