import 'server-only';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import connectDB from '@/lib/mongodb';
import { requireUser, type SessionUser } from '@/lib/authz';
import Conversation, { type IConversation } from '@/models/Conversation';

/**
 * Request schemas and auth for the chat order API (/api/chat/order/**).
 *
 * Customers only, through requireUser (session today; the customer app's bearer token
 * once requireUser accepts it), never by reading cookies here. A conversation that
 * isn't the caller's is a 404, so ids can't be probed.
 */

export async function authorizeCustomerConversation(conversationId: string): Promise<{ user: SessionUser; conv: IConversation } | NextResponse> {
  const user = await requireUser();
  if (user instanceof NextResponse) return user;
  if (!/^chat_[0-9a-f]{16}$/.test(conversationId)) return NextResponse.json({ success: false, error: 'Chat not found' }, { status: 404 });
  await connectDB();
  const conv = await Conversation.findOne({ conversationId }).lean<IConversation | null>();
  if (!conv || conv.customerEmail !== user.email.toLowerCase()) {
    return NextResponse.json({ success: false, error: 'Chat not found' }, { status: 404 });
  }
  return { user, conv };
}

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/);

export const optionChangesSchema = z
  .object({
    color: z.enum(['bw', 'color', 'mixed']).optional(),
    colorPages: z.array(z.number().int().min(1).max(2000)).max(2000).optional(),
    sided: z.enum(['single', 'double']).optional(),
    copies: z.number().int().min(1).max(100).optional(),
    copiesDelta: z.number().int().min(-99).max(99).optional(),
    pageSize: z.enum(['A4', 'A3', 'Legal']).optional(),
    binding: z.enum(['spiral', 'perfect', 'staple', 'none', 'any']).optional(),
    lamination: z.boolean().optional(),
    plasticFile: z.boolean().optional(),
    perSheet: z.number().int().min(1).max(48).optional(),
  })
  .strict();

const itemId = z.string().regex(/^f\d{1,4}$/);

/** Events a customer's client may send (CLIENT_EVENT_TYPES); server events are rejected. */
export const clientEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('start') }),
  z.object({ type: z.literal('select_item'), itemId }),
  z.object({ type: z.literal('remove_item'), itemId }),
  z.object({ type: z.literal('option_set'), itemId: itemId.optional(), changes: optionChangesSchema }),
  z.object({ type: z.literal('delivery_set'), delivery: z.object({ type: z.literal('pickup'), pickupPoint: z.string().trim().min(1).max(200).optional() }) }),
  z.object({ type: z.literal('slot_set'), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slotId: z.string().trim().min(1).max(64) }),
  z.object({ type: z.literal('delivery_speed_set'), speed: z.enum(['standard', 'express', 'sameday', 'shop']) }),
  z.object({ type: z.literal('confirm_quote') }),
  z.object({ type: z.literal('edit_order') }),
  z.object({ type: z.literal('choose_payment'), method: z.enum(['online', 'cod']), quoteVersion: z.number().int().min(1) }),
  z.object({ type: z.literal('cancel') }),
  z.object({ type: z.literal('new_order') }),
]);

const PREVIEW_MAX = 200_000;

export const addressSchema = z.object({
  recipientName: z.string().trim().min(1).max(100),
  recipientPhone: z.string().trim().regex(/^\+?\d[\d\s-]{8,14}\d$/, 'Enter a valid phone number'),
  address: z.string().trim().min(3).max(500),
  landmark: z.string().trim().max(200).optional(),
  city: z.string().trim().min(1).max(100),
  state: z.string().trim().min(1).max(100),
  pinCode: z.string().trim().regex(/^\d{6}$/, 'Enter a 6-digit pincode'),
  location: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
});

export const chatOrderRequestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('event'), event: clientEventSchema, label: z.string().trim().max(80).optional() }),
  z.object({ kind: z.literal('text'), text: z.string().trim().min(1, 'Message cannot be empty').max(2000) }),
  z.object({ kind: z.literal('file'), receipt: z.string().min(10).max(4096) }),
  z.object({
    kind: z.literal('photo'),
    receipt: z.string().min(10).max(4096),
    product: z.enum(['passport_photo', 'id_card_copy', 'mini_prints']),
    perSheet: z.number().int().min(1).max(48),
    preview: z
      .string()
      .max(PREVIEW_MAX)
      .regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/)
      .optional(),
  }),
  z.object({ kind: z.literal('home_delivery'), address: addressSchema }),
  z.object({ kind: z.literal('shop'), shopId: objectId.optional() }),
]);

export type ChatOrderRequest = z.infer<typeof chatOrderRequestSchema>;

export const openChatSchema = z.object({
  shopCode: z.string().trim().min(4).max(12).optional(),
  partnerId: objectId.optional(),
  shopId: objectId.optional(),
  /** Carry files from the customer's draft in another chat (switching shops). */
  fromConversationId: z.string().regex(/^chat_[0-9a-f]{16}$/).optional(),
});

export function badRequest(error: z.ZodError | string): NextResponse {
  const message = typeof error === 'string' ? error : (() => {
    const first = error.issues[0];
    return first ? `${first.path.join('.') || 'request'}: ${first.message}` : 'Invalid request';
  })();
  return NextResponse.json({ success: false, error: message }, { status: 400 });
}
