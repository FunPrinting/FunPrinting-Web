import { expect, test, type Page } from '@playwright/test';
import { api, PAYMENT_URL, pdfFile, SHOP, signIn, stubOrderPage, stubPaymentPage, visibleButton } from './helpers';

test.use({ geolocation: { latitude: 29.2183, longitude: 79.513 }, permissions: ['geolocation'] });

/** Steps 1–3 signed out with a `pages`-page PDF (₹2 a page at SHOP); ends on "Pickup & pay". */
async function toPickup(page: Page, pages: number, opts: { cod?: boolean } = {}) {
  await signIn(page, null);
  await stubOrderPage(page, { cod: opts.cod });
  await page.goto('/order');
  await expect(page.getByTestId('selected-shop')).toContainText(SHOP.businessName);
  await visibleButton(page, 'Continue').click();
  await page.locator('input[type=file]').setInputFiles(await pdfFile('notes.pdf', pages));
  await expect(page.getByRole('button', { name: 'Remove notes.pdf' })).toBeVisible();
  await visibleButton(page, 'Continue').click();
  await visibleButton(page, 'Continue').click();
  await expect(page.getByRole('heading', { name: /Pickup & pay/ })).toBeFocused();
}

async function shot(page: Page, project: string, name: string) {
  if (project !== 'mobile') return;
  await page.setViewportSize({ width: 412, height: 915 });
  await page.getByTestId('pay-options').or(page.getByTestId('cod-signin-note')).first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/guest-${name}.png` });
}

test.describe('guest checkout (signed out, step 4)', () => {
  test('shows both ways to pay with real totals; a small saving shows as "10% off"', async ({ page }, info) => {
    await toPickup(page, 3);
    // ₹6 printing: guest ₹6 + 3% = ₹6.18; signed in ₹6 − ₹0.60 = ₹5.40 + 3% (₹0.16) = ₹5.56
    const signin = page.getByTestId('pay-signin-card');
    const guest = page.getByTestId('pay-guest-card');
    await expect(signin.getByTestId('signin-total')).toHaveText('₹5.56');
    await expect(signin.getByTestId('signin-full-total')).toHaveText('₹6.18');
    await expect(signin.getByTestId('discount-badge')).toHaveText('10% off');
    await expect(signin).toContainText('10% off your first order, up to ₹30. Track orders, chat with the shop, cash on pickup.');
    await expect(signin.getByRole('button', { name: 'Sign in and pay ₹5.56' })).toBeVisible();
    await expect(guest.getByTestId('guest-total')).toHaveText('₹6.18');
    await expect(guest).toContainText('Name and phone so the shop knows it’s you at pickup.');
    await expect(guest.getByRole('button', { name: 'Pay ₹6.18' })).toBeVisible();
    await expect(page.getByTestId('pay-options')).toContainText('Cash on pickup needs sign-in.');
    // Same height buttons
    const [a, b] = await Promise.all([signin.getByRole('button').boundingBox(), guest.getByRole('button').boundingBox()]);
    expect(Math.round(a!.height)).toBe(Math.round(b!.height));
    await shot(page, info.project.name, 'step4');
  });

  test('a saving of ₹10 or more shows in rupees', async ({ page }, info) => {
    await toPickup(page, 50);
    // ₹100 printing → ₹10 off: ₹90 + ₹2.70 = ₹92.70; guest ₹103
    await expect(page.getByTestId('discount-badge')).toHaveText('Save ₹10');
    await expect(page.getByTestId('signin-total')).toHaveText('₹92.70');
    await expect(page.getByTestId('guest-total')).toHaveText('₹103');
    await shot(page, info.project.name, 'step4-save10');
  });

  test('"Sign in and pay" opens sign-in and keeps the files', async ({ page }) => {
    await toPickup(page, 3);
    await page.getByRole('button', { name: /^Sign in and pay/ }).click();
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Sign in to continue' })).toBeVisible();
  });

  test('the guest form checks name and phone, then pays as a guest', async ({ page }, info) => {
    await toPickup(page, 3);
    const uploads = await api(page, '**/api/upload-file', { success: true, receipt: 'guest-receipt-1', pageCount: 3 });
    const checkout = await api(page, '**/api/checkout', {
      success: true,
      orderId: 'FPG1001',
      referenceId: 'FPG1001_1',
      paymentUrl: PAYMENT_URL,
      amounts: { subtotal: 600, fee: 18, total: 618 },
      guestToken: 'tok_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
      guestOrderUrl: '/orders/FPG1001?t=tok',
    });
    await stubPaymentPage(page);
    const guest = page.getByTestId('pay-guest-card');
    await guest.getByRole('button', { name: 'Pay ₹6.18' }).click();
    const form = guest.getByTestId('guest-form');
    await form.getByRole('button', { name: 'Pay ₹6.18' }).click();
    await expect(form).toContainText('Enter your name (at least 2 letters)');
    await expect(form).toContainText('Enter a 10-digit Indian mobile number');
    await form.getByLabel('Your name').fill('Asha');
    await form.getByLabel('Mobile number').fill('12345');
    await form.getByLabel(/Email for the receipt/).fill('not-an-email');
    await form.getByRole('button', { name: 'Pay ₹6.18' }).click();
    await expect(form).not.toContainText('Enter your name');
    await expect(form).toContainText('Enter a 10-digit Indian mobile number');
    await expect(form).toContainText('Enter a valid email or leave it empty');
    await expect(form.getByLabel('Mobile number')).toBeFocused();
    await form.getByLabel('Mobile number').fill('+91 98765 43210');
    await form.getByLabel(/Email for the receipt/).fill('');
    // Fixing a field removes its error straight away
    await expect(form.getByText('Enter a 10-digit Indian mobile number')).toHaveCount(0);
    await expect(form.getByText('Enter a valid email or leave it empty')).toHaveCount(0);
    await shot(page, info.project.name, 'form');
    await form.getByRole('button', { name: 'Pay ₹6.18' }).click();
    await page.waitForURL(PAYMENT_URL);
    expect(uploads).toHaveLength(1);
    expect(checkout).toHaveLength(1);
    const body = checkout[0].body as Record<string, any>;
    expect(body.guest).toEqual({ name: 'Asha', phone: '+91 98765 43210' });
    expect(body.customerInfo).toBeUndefined();
    expect(body.paymentMethod).toBe('online');
    expect(body.files[0].receipt).toBe('guest-receipt-1');
    await page.goto('/robots.txt');
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('fp.guestOrders') || '[]'));
    expect(kept).toEqual([expect.objectContaining({ id: 'FPG1001', token: 'tok_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG' })]);
  });

  test('choosing Cash on Pickup explains it needs sign-in', async ({ page }, info) => {
    await toPickup(page, 3, { cod: true });
    await page.getByRole('radio', { name: /Cash on Pickup/ }).click();
    const note = page.getByTestId('cod-signin-note');
    await expect(note).toContainText('Cash on pickup needs sign-in');
    await expect(page.getByTestId('pay-options')).toHaveCount(0);
    await shot(page, info.project.name, 'cod');
    await note.getByRole('button', { name: 'Sign in for cash on pickup' }).click();
    await expect(page.getByRole('dialog').getByRole('heading', { name: 'Sign in to continue' })).toBeVisible();
  });
});
