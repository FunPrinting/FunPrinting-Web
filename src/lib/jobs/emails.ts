import 'server-only';
import { getMailTransporter, isMailConfigured } from '@/lib/mailer';
import { logger } from '@/lib/logger';

/** Customer emails sent by the job service. Failures are logged, never thrown. */
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

async function send(to: string, subject: string, html: string, replyTo?: string): Promise<boolean> {
  if (!isMailConfigured()) {
    logger.warn({ subject }, 'email not configured; customer email skipped');
    return false;
  }
  try {
    await getMailTransporter().sendMail({ from: process.env.EMAIL_USER || process.env.EMAIL_HOST_USER, to, subject, html, ...(replyTo ? { replyTo } : {}) });
    return true;
  } catch (error) {
    logger.error({ err: error, subject }, 'customer email failed');
    return false;
  }
}

function layout(title: string, body: string) {
  return `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111">
  <h2 style="margin:0 0 12px">${escape(title)}</h2>${body}
  <p style="color:#6b7280;font-size:12px;margin-top:24px">FunPrinting</p></div>`;
}

export function sendShopDelayEmail(opts: { to: string; name: string; orderId: string; shop: string; choiceUrl: string; refundBy?: Date }) {
  const until = opts.refundBy
    ? opts.refundBy.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
    : null;
  return send(
    opts.to,
    `Order #${opts.orderId}: waiting for ${opts.shop} to accept`,
    layout(
      `${opts.shop} hasn't accepted your order yet`,
      `<p>Hi ${escape(opts.name)},</p>
      <p><b>${escape(opts.shop)}</b> hasn't accepted order <b>#${escape(opts.orderId)}</b> yet. You can keep waiting, or cancel and get a full refund now.</p>
      <p><a href="${opts.choiceUrl}" style="display:inline-block;background:#4f46e5;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Refund now or keep waiting</a></p>
      ${until ? `<p>If the shop still hasn't accepted by ${escape(until)}, we'll refund you automatically.</p>` : ''}`
    )
  );
}

export function sendRefundEmail(opts: { to: string; name: string; orderId: string; reason: string }) {
  return send(
    opts.to,
    `Order #${opts.orderId} refunded`,
    layout(
      'Your order has been refunded',
      `<p>Hi ${escape(opts.name)},</p>
      <p>${escape(opts.reason)} We have refunded order <b>#${escape(opts.orderId)}</b> in full to your original payment method. Banks usually take 5–7 working days.</p>`
    )
  );
}

export async function sendPartnerApplicationEmail(opts: { businessName: string; partnerId: string; city?: string }) {
  const { getAdminEmails } = await import('@/lib/authz');
  const to = getAdminEmails();
  if (!to.length) return false;
  const site = (process.env.APP_BASE_URL || process.env.NEXTAUTH_URL || 'https://www.funprinting.store').replace(/\/+$/, '');
  return send(
    to.join(','),
    `New partner application: ${opts.businessName}`,
    layout(
      'New partner application',
      `<p><b>${escape(opts.businessName)}</b>${opts.city ? ` (${escape(opts.city)})` : ''} applied to become a partner shop.</p>
      <p><a href="${site}/admin" style="display:inline-block;background:#4f46e5;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Review in the admin dashboard</a></p>`
    )
  );
}

/**
 * Invitation to join a shop's team (docs/PARTNER_TEAM.md). The link opens /partner/invite/<token>,
 * where the person signs in with this email and accepts or declines.
 */
export function sendTeamInviteEmail(opts: { to: string; shop: string; inviter: string | null; token: string; expiresAt: Date }) {
  const site = (process.env.APP_BASE_URL || process.env.NEXTAUTH_URL || 'https://www.funprinting.store').replace(/\/+$/, '');
  const link = `${site}/partner/invite/${encodeURIComponent(opts.token)}`;
  const who = opts.inviter ? escape(opts.inviter) : 'The owner';
  const until = opts.expiresAt.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
  return send(
    opts.to,
    `${opts.inviter || 'A shop owner'} invited you to ${opts.shop} on FunPrinting`,
    layout(
      `Join ${opts.shop} on FunPrinting`,
      `<p>${who} invited <b>${escape(opts.to)}</b> to help run <b>${escape(opts.shop)}</b>: print orders and customer messages.</p>
      <p><a href="${link}" style="display:inline-block;background:#4f46e5;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">View invitation</a></p>
      <p>You can also open the FunPrinting Partner app and sign in with this email to accept it.</p>
      <p style="color:#6b7280">The invitation expires on ${escape(until)}. If you don't know this shop, ignore this email: nothing happens unless you accept.</p>`
    )
  );
}
/** A message from the contact form, sent to the admins. Reply goes to the customer. */
export async function sendContactMessageEmail(opts: { name: string; email: string; phone: string; topic: string; message: string }) {
  const { getAdminEmails } = await import('@/lib/authz');
  const to = getAdminEmails();
  if (!to.length) return false;
  return send(
    to.join(','),
    `Contact form (${opts.topic}): ${opts.name}`,
    layout(
      'New message from the contact form',
      `<p><b>${escape(opts.name)}</b><br>${escape(opts.email)} · ${escape(opts.phone)}<br>Topic: ${escape(opts.topic)}</p>
      <p style="white-space:pre-wrap;border-left:3px solid #e5e7eb;padding-left:12px">${escape(opts.message)}</p>`
    ),
    opts.email
  );
}

export function sendPickupBroadcastEmail(opts: {
  to: string;
  name: string;
  shop: string;
  pickupPoint: string;
  orderId: string;
  deliveryNumber?: string;
  message: string;
  orderUrl: string;
  /** Google Maps directions to the pickup point (see lib/maps/directions), when it has a location. */
  directionsUrl?: string | null;
}) {
  return send(
    opts.to,
    `${opts.shop} update for ${opts.pickupPoint} (Order #${opts.orderId})`,
    layout(
      `Pickup Update · ${opts.pickupPoint}`,
      `<p>Hi ${escape(opts.name)},</p>
      <p><b>${escape(opts.shop)}</b> sent an update regarding your order <b>#${escape(opts.orderId)}</b>${opts.deliveryNumber ? ` (Tag <b>#${escape(opts.deliveryNumber)}</b>)` : ''} at <b>${escape(opts.pickupPoint)}</b>:</p>
      <blockquote style="margin:14px 0;padding:12px 16px;background:#f3f4f6;border-left:4px solid #4f46e5;border-radius:4px;white-space:pre-wrap">${escape(opts.message)}</blockquote>
      <p><a href="${opts.orderUrl}" style="display:inline-block;background:#4f46e5;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Open Order & Chat with Shop</a>${
        opts.directionsUrl
          ? ` <a href="${escape(opts.directionsUrl)}" style="display:inline-block;margin-left:8px;border:1px solid #4f46e5;color:#4f46e5;padding:9px 17px;border-radius:8px;text-decoration:none">Get directions</a>`
          : ''
      }</p>`
    )
  );
}
