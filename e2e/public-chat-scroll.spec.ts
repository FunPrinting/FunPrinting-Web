import { expect, test } from '@playwright/test';
import { CUSTOMER, json, signIn } from './helpers';

/** Opening a chat shows the newest message inside the chat box; the page itself must not jump to the footer. */
test.describe('chat scrolling', () => {
  test.use({ viewport: { width: 412, height: 915 } });

  test('messages page: the chat list scrolls, the page stays at the top', async ({ page }) => {
    await signIn(page, CUSTOMER);
    const now = Date.now();
    const messages = Array.from({ length: 30 }, (_, i) => ({
      _id: `m${String(i).padStart(3, '0')}`,
      conversationId: 'c1',
      senderType: i % 2 ? 'partner' : 'customer',
      senderId: 'x',
      senderName: i % 2 ? 'Copy Corner' : 'Riya',
      body: `Message number ${i + 1}`,
      createdAt: new Date(now - (30 - i) * 60_000).toISOString(),
    }));
    await page.route('**/api/chat/conversations?role=customer', (r) =>
      r.fulfill(json({ success: true, conversations: [{ conversationId: 'c1', partnerId: 'p1', partnerName: 'Copy Corner', lastMessageAt: new Date(now).toISOString(), lastMessagePreview: 'Message number 30', unreadCustomer: 0 }] }))
    );
    await page.route('**/api/chat/conversations/c1/messages**', (r) => r.fulfill(json({ success: true, messages, hasOlder: false })));
    await page.goto('/messages');
    await expect(page.getByText('Message number 29', { exact: true })).toBeAttached();
    await page.waitForTimeout(800);
    // The chat box scrolled to its newest message...
    const listScroll = () => page.evaluate(() => [...document.querySelectorAll('div')].filter((d) => d.scrollHeight > d.clientHeight + 10 && getComputedStyle(d).overflowY === 'auto').map((d) => d.scrollTop));
    expect(Math.max(0, ...(await listScroll()))).toBeGreaterThan(100);
    // ...and the page itself did not jump down to the footer
    expect(await page.evaluate(() => window.scrollY)).toBeLessThan(200);
    await expect(page.getByRole('heading', { name: 'Messages' })).toBeInViewport();
    await page.screenshot({ path: 'test-results/chat-scroll.png' });
  });
});
