import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendMail = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@/lib/mailer', () => ({ isMailConfigured: () => true, getMailTransporter: () => ({ sendMail }) }));

import { sendPickupBroadcastEmail } from '@/lib/jobs/emails';

const base = {
  to: 'asha@example.com',
  name: 'Asha',
  shop: 'North Gate Prints',
  pickupPoint: 'Gate 1',
  orderId: 'ORD1',
  message: 'Your prints are ready.',
  orderUrl: 'https://www.funprinting.store/orders/ORD1',
};

describe('sendPickupBroadcastEmail', () => {
  beforeEach(() => sendMail.mockClear());

  it('adds a Get directions link when the pickup point has a location', async () => {
    const url = 'https://www.google.com/maps/dir/?api=1&destination=12.971600,77.594600&travelmode=driving';
    await sendPickupBroadcastEmail({ ...base, directionsUrl: url });
    const html = (sendMail.mock.calls[0] as unknown as [{ html: string }])[0].html;
    expect(html).toContain(`href="${url.replace(/&/g, '&amp;')}"`);
    expect(html).toContain('Get directions');
    expect(html).not.toMatch(/rapido/i);
  });

  it('leaves the link out without a location', async () => {
    await sendPickupBroadcastEmail(base);
    const html = (sendMail.mock.calls[0] as unknown as [{ html: string }])[0].html;
    expect(html).not.toContain('Get directions');
  });
});
