import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/authz';
import connectDB from '@/lib/mongodb';
import CreatorEarning from '@/models/CreatorEarning';
import User from '@/models/User';
import { processCreatorPayout } from '@/lib/razorpayPayouts';

/** Earnings that may still be paid out. A 'failed' one can be retried by the admin. */
const OWED = ['pending', 'failed'];

/** Moves an owed earning to 'processing' in one update, so only one caller can pay it. */
function claim(earningId: unknown, from: string[]) {
  return CreatorEarning.findOneAndUpdate({ _id: earningId, status: { $in: from } }, { $set: { status: 'processing' } }, { new: true });
}

/** 404/400 response for an earning that could not be claimed. */
async function notOwed(earningId: unknown) {
  const current = await CreatorEarning.findById(earningId).select('status').lean<{ status: string } | null>();
  if (!current) {
    return NextResponse.json({ success: false, error: 'Earning not found' }, { status: 404 });
  }
  const error =
    current.status === 'paid'
      ? 'Earning already paid'
      : current.status === 'processing'
        ? 'Earning is already being processed'
        : `Earning is ${current.status}; it can't be paid`;
  return NextResponse.json({ success: false, error }, { status: 400 });
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin();
  if (auth instanceof NextResponse) return auth;

  try {
    await connectDB();
    
    const body = await request.json();
    const { earningId, batchProcess, markAsPaid, transactionId } = body;
    
    // Manual mark as paid (for manual bank/UPI transfers). Only an earning still owed
    // can be marked: never one cancelled by a refund, or one already paid.
    if (markAsPaid && earningId) {
      const earning = await CreatorEarning.findOneAndUpdate(
        { _id: earningId, status: { $in: OWED } },
        {
          $set: {
            status: 'paid',
            notes: transactionId
              ? `Manual payout - Transaction ID: ${String(transactionId).slice(0, 100)}`
              : 'Manual payout completed',
          },
        },
        { new: true }
      );
      if (!earning) return notOwed(earningId);
      
      return NextResponse.json({
        success: true,
        message: 'Marked as paid successfully',
      });
    }

    // Automatic payouts need RazorpayX. Without it no money can move, so nothing is
    // marked paid here: the admin pays by hand and uses "mark as paid".
    if (!process.env.RAZORPAYX_ACCOUNT_NUMBER) {
      return NextResponse.json(
        { success: false, error: 'Automatic payouts are not set up (RazorpayX). Pay the creator manually, then mark the earning as paid.' },
        { status: 400 }
      );
    }
    
    if (batchProcess) {
      // Process all pending earnings
      const pendingEarnings = await CreatorEarning.find({ status: 'pending' })
        .select('_id')
        .limit(10); // Process in batches of 10
      
      const results = [];
      
      for (const pending of pendingEarnings) {
        // A parallel batch run or a single click may have taken it already
        const earning = await claim(pending._id, ['pending']);
        if (!earning) continue;
        try {
          const result = await processSingleEarning(earning);
          results.push({
            earningId: earning._id,
            success: result.success,
            error: result.error,
          });
        } catch (error: any) {
          results.push({
            earningId: earning._id,
            success: false,
            error: error.message,
          });
        }
      }
      
      const successCount = results.filter(r => r.success).length;
      const failCount = results.length - successCount;
      
      return NextResponse.json({
        success: true,
        message: `Processed ${successCount} payouts successfully, ${failCount} failed`,
        results,
      });
    }
    
    // Process single earning
    if (!earningId) {
      return NextResponse.json(
        { success: false, error: 'Earning ID is required' },
        { status: 400 }
      );
    }
    
    // Claimed atomically: two clicks (or a click during a batch run) pay once
    const earning = await claim(earningId, OWED);
    if (!earning) return notOwed(earningId);
    
    const result = await processSingleEarning(earning);
    
    if (result.success) {
      return NextResponse.json({
        success: true,
        message: 'Payout processed successfully',
        payoutId: result.payoutId,
      });
    } else {
      return NextResponse.json(
        { success: false, error: result.error || 'Payout processing failed' },
        { status: 500 }
      );
    }
  } catch (error) {
    console.error('Error processing payout:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to process payout' },
      { status: 500 }
    );
  }
}

/** Pays one earning that the caller has already claimed (status 'processing'). */
async function processSingleEarning(earning: any): Promise<{ success: boolean; payoutId?: string; error?: string }> {
  try {
    // Get creator details
    const creator = await User.findById(earning.creatorUserId);
    
    if (!creator) {
      earning.status = 'failed';
      earning.notes = 'Creator not found';
      await earning.save();
      return { success: false, error: 'Creator not found' };
    }
    
    // Check for payout details
    const hasUpi = !!creator.upiId;
    const hasBank = !!(
      creator.bankDetails?.accountNumber && 
      creator.bankDetails?.ifscCode
    );
    
    if (!hasUpi && !hasBank) {
      earning.status = 'failed';
      earning.notes = 'Creator has no valid payout method';
      await earning.save();
      return { success: false, error: 'Creator has no valid payout method configured' };
    }
    
    // Mark as processing
    earning.status = 'processing';
    earning.payoutMethod = hasUpi ? 'upi' : 'bank';
    earning.payoutDestination = hasUpi 
      ? creator.upiId 
      : `${creator.bankDetails?.bankName || 'Bank'} - ****${creator.bankDetails?.accountNumber?.slice(-4)}`;
    await earning.save();
    
    // Process via RazorpayX
    const payoutResult = await processCreatorPayout(
      {
        _id: earning._id.toString(),
        creatorUserId: earning.creatorUserId.toString(),
        amount: earning.amount,
        orderId: earning.orderId,
      },
      {
        _id: creator._id.toString(),
        name: creator.name,
        email: creator.email,
        phone: creator.phone,
        upiId: creator.upiId,
        bankDetails: creator.bankDetails,
      }
    );
    
    if (payoutResult.success) {
      earning.status = 'paid';
      earning.notes = `Payout ID: ${payoutResult.payoutId}`;
      await earning.save();
      
      console.log(`✅ Payout processed for earning ${earning._id}: ${payoutResult.payoutId}`);
      
      return { success: true, payoutId: payoutResult.payoutId };
    } else {
      earning.status = 'failed';
      earning.notes = payoutResult.error || 'Payout failed';
      await earning.save();
      
      console.error(`❌ Payout failed for earning ${earning._id}: ${payoutResult.error}`);
      
      return { success: false, error: payoutResult.error };
    }
  } catch (error: any) {
    console.error('Error in processSingleEarning:', error);
    
    earning.status = 'failed';
    earning.notes = error.message || 'Unknown error';
    await earning.save();
    
    return { success: false, error: error.message };
  }
}
