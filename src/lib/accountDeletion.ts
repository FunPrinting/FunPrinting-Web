import 'server-only';
import crypto from 'crypto';
import connectDB from '@/lib/mongodb';
import { logger } from '@/lib/logger';
import User from '@/models/User';
import Partner from '@/models/Partner';
import Shop from '@/models/Shop';
import Order from '@/models/Order';
import PrintJob from '@/models/PrintJob';
import Payment from '@/models/Payment';
import Conversation from '@/models/Conversation';
import ChatMessage from '@/models/ChatMessage';
import OrderDraft from '@/models/OrderDraft';
import CustomerDevice from '@/models/CustomerDevice';
import PartnerDevice from '@/models/PartnerDevice';
import CustomerAuthCode from '@/models/CustomerAuthCode';
import DeviceAuthCode from '@/models/DeviceAuthCode';
import VerificationToken from '@/models/VerificationToken';
import DynamicTemplate from '@/models/DynamicTemplate';
import ErrorGroup from '@/models/ErrorGroup';
import PushTicket from '@/models/PushTicket';

/**
 * Account and shop deletion (docs/ACCOUNT_DELETION.md).
 *
 * Order of work, so a crash midway never leaves a half-usable account:
 *   1. sign out every app session (customer and partner devices),
 *   2. mark the account/shop deleted in one write (User.isActive false; Partner unlinked),
 *   3. clean up (anonymise orders and payments, delete chats, templates, devices, codes),
 *   4. delete the User document last.
 * Every step is idempotent, so running it again after a crash finishes the job.
 * Logs carry ids only, never emails.
 */

export class DeletionError extends Error {
  constructor(message: string, public status: number, public code: string) {
    super(message);
  }
}

/** Customer orders that are paid (or cash approved) and not finished yet. */
export const CUSTOMER_OPEN_STATUSES = ['paid', 'processing', 'printing', 'printed', 'ready_for_pickup', 'dispatched'] as const;
/** Shop orders that would be stranded: waiting for acceptance or COD approval, accepted, printing, ready, out for delivery. */
export const SHOP_OPEN_STATUSES = ['pending_cod_approval', ...CUSTOMER_OPEN_STATUSES] as const;
/** Unpaid orders of a deleted customer: cancelled so a shop never acts on them. */
const UNPAID_STATUSES = ['pending_payment', 'pending_cod_approval'];

export const DELETED_NAME = 'Deleted user';
const DELETED_PHONE = '0000000000';
/** Partner.userId of a deleted shop: frees the unique index so the owner may register again. */
export const deletedPartnerUserId = (partnerId: string) => `deleted:${partnerId}`;

const isHex24 = (s: string) => /^[0-9a-fA-F]{24}$/.test(s);

async function userOrNull(userId: string) {
  if (!isHex24(userId)) return null;
  return User.findById(userId).select('_id email').lean<{ _id: unknown; email?: string } | null>();
}

function ownerFilter(userId: string, email: string | undefined) {
  return email ? { $or: [{ userId }, { 'customerInfo.email': email }] } : { userId };
}

function shopOrdersFilter(partnerId: string) {
  return { $or: [{ partnerId }, { 'deliveryOption.partnerId': partnerId }], status: { $in: SHOP_OPEN_STATUSES as unknown as string[] } };
}

/** Throws 409 orders_in_progress when the shop still has orders to finish. */
async function assertShopIdle(partnerId: string): Promise<void> {
  const open = await Order.countDocuments(shopOrdersFilter(partnerId));
  if (open) {
    throw new DeletionError(
      `Your shop has ${open} order${open === 1 ? '' : 's'} in progress. Finish them (picked up or delivered), or cancel and refund them, before deleting the shop.`,
      409,
      'orders_in_progress'
    );
  }
}

// ---------------------------------------------------------------- shop

/**
 * Deletes a shop (Partner): signs out its devices, deactivates it for good and unlinks the
 * owner, then removes personal data. Orders keep partnerId and the business name.
 */
export async function deleteShop(partnerId: string, { checkOrders = true }: { checkOrders?: boolean } = {}): Promise<void> {
  await connectDB();
  const partner = await Partner.findById(partnerId).select('_id deletedAt').lean<{ _id: unknown; deletedAt?: Date } | null>();
  if (!partner) throw new DeletionError('Shop not found', 404, 'not_found');
  if (checkOrders) await assertShopIdle(partnerId);

  // 1. Sessions first: every device of the shop (owner and team) is signed out
  const { revokeAllDevices } = await import('@/lib/partnerAuth/service');
  await revokeAllDevices(partnerId, 'shop deleted');

  // 2. One write: deactivated, unlinked from the owner (Partner.userId is unique), team and
  //    personal fields gone. Never matches again: it has no owner, so no one can reactivate it.
  await Partner.updateOne(
    { _id: partnerId },
    {
      $set: {
        userId: deletedPartnerUserId(partnerId),
        isActive: false,
        isOnline: false,
        deletedAt: partner.deletedAt ?? new Date(),
        phoneNumbers: [],
        address: {},
        deliveryPoints: [],
      },
      // razorpayAccountId is kept: it is an account id (no personal data) needed to reconcile past Route transfers
      $unset: { pendingApproval: '', team: '', ownerName: '', payout: '', location: '', 'aiAssistant.faqNotes': '' },
    }
  );

  // 3. Clean up: QR codes stop working, open team invitations, devices and their push tokens are gone
  const { cancelInvites } = await import('@/lib/partnerTeam');
  await cancelInvites({ partnerId });
  await Shop.updateMany({ partnerId }, { $set: { isActive: false }, $unset: { phone: '' } });
  const devices = await PartnerDevice.find({ partnerId }).select('expoPushToken').lean<Array<{ expoPushToken?: string }>>();
  const tokens = devices.map((d) => d.expoPushToken).filter((t): t is string => Boolean(t));
  if (tokens.length) await PushTicket.deleteMany({ token: { $in: tokens } });
  await PartnerDevice.deleteMany({ partnerId });
  await DeviceAuthCode.deleteMany({ partnerId });
  logger.info({ partnerId }, 'shop deleted');
}

/** POST /api/partner/delete: the owner deletes the shop; the user account stays. */
export async function deleteShopByOwner(partner: { _id: unknown; businessName?: string }, role: 'owner' | 'member', confirm: unknown): Promise<void> {
  if (role !== 'owner') throw new DeletionError('Only the shop owner can delete the shop. To leave it, remove yourself in the Team card.', 403, 'owner_only');
  const expected = String(partner.businessName ?? '').trim().toLowerCase();
  if (typeof confirm !== 'string' || !expected || confirm.trim().toLowerCase() !== expected) {
    throw new DeletionError('Type the shop name exactly as shown to confirm.', 400, 'confirm_mismatch');
  }
  await deleteShop(String(partner._id));
}

// ---------------------------------------------------------------- account

/** Cloudinary public id and resource type from a delivery URL, or null for other hosts. */
export function cloudinaryAsset(url: string): { publicId: string; resourceType: 'image' | 'raw' | 'video' } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.hostname !== 'res.cloudinary.com') return null;
  const m = /^\/[^/]+\/(image|raw|video)\/upload\/(?:[^/]*,[^/]*\/)?(?:v\d+\/)?(.+)$/.exec(u.pathname);
  if (!m) return null;
  const resourceType = m[1] as 'image' | 'raw' | 'video';
  const path = decodeURIComponent(m[2]);
  // Raw files keep their extension in the public id; images and videos do not
  return { resourceType, publicId: resourceType === 'raw' ? path : path.replace(/\.[^/.]+$/, '') };
}

/** Best effort: deletes uploaded files of finished orders from Cloudinary. Never throws. */
async function deleteOrderFiles(urls: string[]): Promise<void> {
  if (!urls.length || !process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_KEY || !process.env.CLOUDINARY_API_SECRET) return;
  try {
    const { v2: cloudinary } = await import('cloudinary');
    const assets = urls.map(cloudinaryAsset).filter((a): a is NonNullable<typeof a> => Boolean(a)).slice(0, 100);
    const work = Promise.allSettled(assets.map((a) => cloudinary.uploader.destroy(a.publicId, { resource_type: a.resourceType, invalidate: true })));
    await Promise.race([work, new Promise((resolve) => setTimeout(resolve, 8000))]);
  } catch (error) {
    logger.warn({ err: error }, 'account deletion: file cleanup failed');
  }
}

interface OrderFiles {
  fileURL?: string;
  fileURLs?: string[];
  printURLs?: (string | null)[];
  filledDocxUrl?: string;
  filledPdfUrl?: string;
}

/**
 * Anonymises the customer's orders, print jobs and payments (kept for GST: 72 months).
 * Amounts, dates, items, shop and business name stay; name, email, phone, delivery address,
 * form data and the account link go. Returns uploaded file URLs of finished orders.
 */
async function anonymiseCustomerRecords(userId: string, email: string | undefined): Promise<string[]> {
  const filter = ownerFilter(userId, email);
  // Unique per deletion: Payment has a unique (userEmail, idempotencyKey) index and the
  // placeholder must never match a real sign-in (.invalid cannot receive email)
  const placeholderEmail = `deleted-${crypto.randomBytes(8).toString('hex')}@deleted.invalid`;

  const finished = await Order.find({ ...filter, status: { $in: ['completed', 'delivered', 'cancelled', 'refunded', ...UNPAID_STATUSES] } })
    .select('fileURL fileURLs printURLs filledDocxUrl filledPdfUrl')
    .lean<OrderFiles[]>();
  const files = finished.flatMap((o) => [o.fileURL, ...(o.fileURLs ?? []), ...(o.printURLs ?? []), o.filledDocxUrl, o.filledPdfUrl]).filter((u): u is string => typeof u === 'string' && u.length > 0);

  const orders = await Order.find(filter).select('orderId').lean<Array<{ orderId?: string }>>();
  const orderIds = orders.map((o) => o.orderId).filter((id): id is string => Boolean(id));

  await Order.updateMany({ ...filter, status: { $in: UNPAID_STATUSES } }, { $set: { status: 'cancelled' } });
  await Order.updateMany(filter, {
    $set: {
      'customerInfo.name': DELETED_NAME,
      'customerInfo.phone': DELETED_PHONE,
      'customerInfo.email': placeholderEmail,
      deletedUser: true,
    },
    $unset: {
      userId: '',
      contactEmail: '',
      formData: '',
      'templateData.formData': '',
      chatConversationId: '',
      verificationOtp: '',
      'deliveryOption.location': '',
      'deliveryOption.address': '',
      'deliveryOption.flatBuilding': '',
      'deliveryOption.landmark': '',
      'deliveryOption.pinCode': '',
      'deliveryOption.recipientName': '',
      'deliveryOption.recipientPhone': '',
      'deliveryOption.handover': '',
    },
  });
  if (orderIds.length) {
    await PrintJob.updateMany(
      { orderId: { $in: orderIds } },
      {
        $set: { 'customerInfo.name': DELETED_NAME },
        $unset: {
          'customerInfo.phone': '',
          'customerInfo.email': '',
          'deliveryOption.recipientName': '',
          'deliveryOption.recipientPhone': '',
          'deliveryOption.address': '',
          'deliveryOption.flatBuilding': '',
          'deliveryOption.pinCode': '',
        },
      }
    );
  }
  await Payment.updateMany(
    email ? { $or: [{ userId }, { userEmail: email }] } : { userId },
    { $set: { userEmail: placeholderEmail }, $unset: { userId: '', 'template.formData': '' } }
  );
  return files;
}

/** Deletes the customer's chats (conversations, messages, chat order drafts). */
async function deleteCustomerChats(userId: string, email: string | undefined): Promise<void> {
  const convs = email ? await Conversation.find({ customerEmail: email }).select('conversationId').lean<Array<{ conversationId: string }>>() : [];
  const drafts = await OrderDraft.find(email ? { $or: [{ userId }, { userEmail: email }] } : { userId }).select('conversationId').lean<Array<{ conversationId: string }>>();
  const ids = Array.from(new Set([...convs.map((c) => c.conversationId), ...drafts.map((d) => d.conversationId)]));
  if (ids.length) {
    await ChatMessage.deleteMany({ conversationId: { $in: ids } });
    await OrderDraft.deleteMany({ conversationId: { $in: ids } });
    await Conversation.deleteMany({ conversationId: { $in: ids } });
  }
  await OrderDraft.deleteMany(email ? { $or: [{ userId }, { userEmail: email }] } : { userId });
}

/**
 * POST /api/account/delete: deletes the user's whole account. A shop they own is deleted
 * too; their email is removed from any shop team.
 */
export async function deleteAccount(userId: string): Promise<void> {
  await connectDB();
  const user = await userOrNull(userId);
  if (!user) throw new DeletionError('Account not found', 401, 'unauthorized');
  const email = user.email?.toLowerCase();

  // Checks before anything changes
  const openOrders = await Order.countDocuments({ ...ownerFilter(userId, email), status: { $in: CUSTOMER_OPEN_STATUSES as unknown as string[] } });
  if (openOrders) {
    throw new DeletionError(
      `You have ${openOrders} paid order${openOrders === 1 ? '' : 's'} in progress. Wait until ${openOrders === 1 ? 'it is' : 'they are'} picked up or delivered, or ask the shop to cancel and refund, then delete your account.`,
      409,
      'orders_in_progress'
    );
  }
  const owned = await Partner.findOne({ userId }).select('_id').lean<{ _id: unknown } | null>();
  if (owned) await assertShopIdle(String(owned._id));

  // 1. Sign out every app session of this person
  const { revokeCustomerDevice } = await import('@/lib/customerAuth/service');
  const { revokeDevice } = await import('@/lib/partnerAuth/service');
  const customerDevices = await CustomerDevice.find({ userId }).select('deviceId expoPushToken').lean<Array<{ deviceId: string; expoPushToken?: string }>>();
  const partnerDevices = await PartnerDevice.find({ userId }).select('deviceId expoPushToken').lean<Array<{ deviceId: string; expoPushToken?: string }>>();
  for (const d of customerDevices) await revokeCustomerDevice(d.deviceId, 'account deleted');
  for (const d of partnerDevices) await revokeDevice(d.deviceId, 'account deleted');

  // 2. Mark deleted: an inactive account cannot sign in while cleanup runs
  await User.updateOne({ _id: userId }, { $set: { isActive: false }, $unset: { upiId: '', bankDetails: '', phone: '', password: '' } });

  // 3. Shop and team
  if (owned) await deleteShop(String(owned._id), { checkOrders: false });
  if (email) {
    await Partner.updateMany({ 'team.email': email }, { $pull: { team: { email } } });
    const { cancelInvites } = await import('@/lib/partnerTeam');
    await cancelInvites({ email });
  }

  // 4. Records kept by law are anonymised; the rest is deleted
  const files = await anonymiseCustomerRecords(userId, email);
  await deleteCustomerChats(userId, email);
  await DynamicTemplate.deleteMany({ createdByType: 'user', $or: [{ createdByUserId: userId }, ...(email ? [{ createdByEmail: email }, { createdBy: email }] : [])] });
  await ErrorGroup.updateMany({ userId }, { $unset: { userId: '' } }).catch(() => undefined);
  await CustomerAuthCode.deleteMany({ userId });
  await DeviceAuthCode.deleteMany({ userId });
  if (email) {
    await VerificationToken.deleteMany({ email });
    const { clearOtps } = await import('@/lib/otp-store');
    await clearOtps(email).catch(() => undefined);
  }
  const tokens = [...customerDevices, ...partnerDevices].map((d) => d.expoPushToken).filter((t): t is string => Boolean(t));
  if (tokens.length) await PushTicket.deleteMany({ token: { $in: tokens } });
  await CustomerDevice.deleteMany({ userId });
  await PartnerDevice.deleteMany({ userId });

  // 5. The account itself
  await User.deleteOne({ _id: userId });
  logger.info({ userId, partnerId: owned ? String(owned._id) : undefined }, 'account deleted');

  // Uploaded files of finished orders; best effort, never blocks the deletion
  await deleteOrderFiles(files);
}
