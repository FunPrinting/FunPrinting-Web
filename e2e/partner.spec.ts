import { expect, test, type Page } from '@playwright/test';
import { api, signIn, type TestUser } from './helpers';

const OWNER: TestUser = { name: 'Asha Verma', email: 'asha@example.com' };
const MEMBER: TestUser = { name: 'Ravi', email: 'ravi@example.com' };

const PARTNER = {
  _id: '64b000000000000000000a01',
  businessName: 'Copy Corner',
  address: { city: 'Haldwani', state: 'Uttarakhand', zipCode: '263139' },
  isActive: true,
  isOnline: true,
  acceptanceMode: 'manual',
  payout: { method: 'upi', display: 'as***@okaxis', beneficiaryName: 'Asha Verma', status: 'active', updatedAt: '2026-01-01T00:00:00.000Z' },
  deliveryPoints: [],
  phoneNumbers: [],
};

const PENDING_ORDER = {
  orderId: 'FP2001',
  status: 'paid',
  amount: 50,
  createdAt: '2026-11-18T10:00:00.000Z',
  originalFileName: 'notes.pdf',
  job: { jobId: 'j1', status: 'pending_acceptance' },
};

async function stubPortal(page: Page, role: 'owner' | 'member', partner: Record<string, unknown> = PARTNER) {
  const user = role === 'owner' ? OWNER : MEMBER;
  await signIn(page, user);
  const profile = await api(page, '**/api/partner/profile', (req) =>
    req.method() === 'POST' ? { success: true, partner: { ...partner, ...(req.postDataJSON() as object) } } : { success: true, partner, role }
  );
  await api(page, '**/api/partner/orders', { success: true, orders: [PENDING_ORDER] });
  await api(page, '**/api/partner/financials', { success: true, financials: { todayEarnings: 45, totalEarnings: 900, completedOrdersCount: 12 } });
  await api(page, '**/api/partner/payout', { payout: partner.payout });
  await api(page, '**/api/partner/devices', { success: true, devices: [] });
  const team = await api(page, '**/api/partner/team', {
    team: { owner: { email: OWNER.email, name: OWNER.name }, members: [{ email: MEMBER.email, addedAt: '2026-11-01T00:00:00.000Z' }], limit: 5, role },
  });
  return { profile, team };
}

test.describe('partner portal', () => {
  test('signed-in partner pages use the partner navbar, not the customer site chrome', async ({ page }) => {
    await stubPortal(page, 'owner');
    await page.goto('/partner/dashboard');
    const nav = page.getByRole('navigation', { name: 'Partner' });
    await expect(nav.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
    for (const name of ['Messages', 'Shop', 'Services', 'Payouts', 'Settings', 'Apps']) await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
    // Pending count badge on Orders
    await expect(nav.getByRole('link', { name: /Orders/ })).toContainText('1');
    await expect(page.getByText('Taking orders')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Cart' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Templates' })).toHaveCount(0);
    await expect(page.getByText('Install app')).toHaveCount(0);

    await nav.getByRole('link', { name: /Orders/ }).click();
    await expect(page).toHaveURL(/\/partner\/orders$/);
    await expect(page.getByText('Waiting for your OK')).toBeVisible();

    await page.getByRole('button', { name: 'Account menu' }).click();
    await expect(page.getByText('Owner', { exact: true })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Open customer site' })).toBeVisible();
  });

  test('the public partner page keeps the customer site chrome', async ({ page }) => {
    await signIn(page, null);
    await page.goto('/partner');
    await expect(page.getByRole('link', { name: 'Cart' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Partner' })).toHaveCount(0);
  });

  test('the owner renames the shop and the navbar updates', async ({ page }) => {
    const { profile } = await stubPortal(page, 'owner');
    await page.goto('/partner/settings');
    await expect(page.getByText(`1 of 5 places used (members and open invitations)`)).toBeVisible();
    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Shop name').fill('Copy Corner Plus');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Shop name saved')).toBeVisible();
    expect(profile.find((c) => c.method === 'POST')?.body).toEqual({ businessName: 'Copy Corner Plus' });
    await expect(page.locator('header').getByText('Copy Corner Plus')).toBeVisible();
  });

  test('a team member sees owner-only settings read-only', async ({ page }) => {
    await stubPortal(page, 'member');
    await page.goto('/partner/settings');
    await expect(page.getByText('Only the owner can rename the shop.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Edit' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Leave this shop' })).toBeVisible();
    await expect(page.getByLabel('Add someone by email')).toHaveCount(0);

    await page.goto('/partner/payouts');
    await expect(page.getByText('as***@okaxis')).toBeVisible();
    await expect(page.getByText('Only the owner can change the payout account.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change payout account' })).toHaveCount(0);
  });
});
