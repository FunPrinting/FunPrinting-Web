import 'server-only';
import { getMailTransporter, isMailConfigured } from '@/lib/mailer';
import { logger } from '@/lib/logger';

/** Review notification emails. Failures are logged, never thrown. */
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const siteUrl = () => (process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXTAUTH_URL || 'https://funprinting.store').replace(/\/+$/, '');
const stars = (n: number) => '★'.repeat(n) + '☆'.repeat(5 - n);

async function send(to: string, subject: string, html: string): Promise<boolean> {
  if (!isMailConfigured()) {
    logger.warn({ subject }, 'email not configured; review email skipped');
    return false;
  }
  try {
    await getMailTransporter().sendMail({ from: process.env.EMAIL_USER || process.env.EMAIL_HOST_USER, to, subject, html });
    return true;
  } catch (error) {
    logger.error({ err: error, subject }, 'review email failed');
    return false;
  }
}

function layout(title: string, body: string, templateId: string) {
  const link = `${siteUrl()}/templates/fill/${encodeURIComponent(templateId)}#reviews`;
  return `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111">
  <h2 style="margin:0 0 12px">${escape(title)}</h2>${body}
  <p><a href="${escape(link)}" style="display:inline-block;background:#4f46e5;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">See the review</a></p>
  <p style="color:#6b7280;font-size:12px;margin-top:24px">FunPrinting</p></div>`;
}

/** To the creator: someone reviewed their template. */
export function sendNewReviewEmail(o: { to: string; templateId: string; templateName: string; reviewer: string; rating: number; text: string }) {
  return send(
    o.to,
    `New ${o.rating}★ review of ${o.templateName}`,
    layout(
      `${o.reviewer} reviewed ${o.templateName}`,
      `<p style="font-size:18px;color:#f59e0b;margin:0">${stars(o.rating)}</p>${o.text ? `<p style="white-space:pre-wrap">${escape(o.text)}</p>` : ''}<p>You can reply to it on the template page.</p>`,
      o.templateId
    )
  );
}

/** To the reviewer: the creator replied. */
export function sendReviewReplyEmail(o: { to: string; templateId: string; templateName: string; reply: string }) {
  return send(
    o.to,
    `The creator of ${o.templateName} replied to your review`,
    layout(`Reply to your review of ${o.templateName}`, `<p style="white-space:pre-wrap">${escape(o.reply)}</p>`, o.templateId)
  );
}
