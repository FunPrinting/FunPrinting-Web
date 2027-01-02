import 'server-only';
import connectDB from '@/lib/mongodb';
import { logger } from '@/lib/logger';
import Payment from '@/models/Payment';
import TemplateUse from '@/models/TemplateUse';

/** Statuses of a template purchase that still counts as bought (a partial refund keeps access). */
export const PURCHASED: Array<'paid' | 'partially_refunded'> = ['paid', 'partially_refunded'];

/**
 * Records that `user` made a document from a free template (paid ones are Payment records).
 * Never throws: a failure here must not fail the document.
 */
export async function recordTemplateUse(templateId: unknown, user: { id?: string | null; email?: string | null }): Promise<void> {
  const email = user.email?.toLowerCase();
  if (typeof templateId !== 'string' || !templateId || !(user.id || email)) return;
  try {
    await connectDB();
    const now = new Date();
    await TemplateUse.updateOne(
      user.id ? { templateId, userId: user.id } : { templateId, userEmail: email },
      { $inc: { count: 1 }, $set: { at: now, ...(email ? { userEmail: email } : {}) }, $setOnInsert: { firstAt: now } },
      { upsert: true }
    );
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : err, templateId }, 'could not record template use');
  }
}

/** True when the user made a document from the template or bought it. */
export async function hasUsedTemplate(templateId: string, user: { id?: string | null; email?: string | null }): Promise<boolean> {
  await connectDB();
  const email = user.email?.toLowerCase();
  const or = [...(user.id ? [{ userId: user.id }] : []), ...(email ? [{ userEmail: email }] : [])];
  if (!or.length) return false;
  const [used, bought] = await Promise.all([
    TemplateUse.exists({ templateId, $or: or }),
    Payment.exists({ purpose: 'template', templateId, status: { $in: PURCHASED }, $or: or }),
  ]);
  return Boolean(used || bought);
}

/** Purchases and free uses (documents made) per template id. */
export async function usageCounts(): Promise<{ purchases: Map<string, number>; uses: Map<string, number> }> {
  await connectDB();
  const [bought, used] = await Promise.all([
    Payment.aggregate<{ _id: string; count: number }>([
      { $match: { purpose: 'template', status: { $in: PURCHASED }, templateId: { $exists: true, $ne: null } } },
      { $group: { _id: '$templateId', count: { $sum: 1 } } },
    ]),
    TemplateUse.aggregate<{ _id: string; count: number }>([{ $group: { _id: '$templateId', count: { $sum: '$count' } } }]),
  ]);
  return { purchases: new Map(bought.map((c) => [c._id, c.count])), uses: new Map(used.map((c) => [c._id, c.count])) };
}
