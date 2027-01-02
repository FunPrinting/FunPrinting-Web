import { expect, test, type Page } from '@playwright/test';
import { api, CUSTOMER, signIn } from './helpers';

/** A pickup order at a shop with coordinates (GeoJSON [lng, lat]). */
const ORDER = {
  _id: '64b000000000000000000301',
  orderId: 'FP3001',
  orderType: 'file',
  customerInfo: { name: 'Riya Sharma', phone: '9876543210', email: 'riya@example.com' },
  deliveryOption: { type: 'pickup', partnerId: '64b000000000000000000a01' },
  partnerInfo: {
    _id: '64b000000000000000000a01',
    businessName: 'Copy Corner',
    phone: '9876500000',
    address: { street: 'Station Road', city: 'Haldwani', state: 'Uttarakhand', zipCode: '263139' },
    location: { type: 'Point', coordinates: [79.513, 29.2183] },
    deliveryPoints: [],
  },
  status: 'ready_for_pickup',
  paymentStatus: 'completed',
  amount: 120,
  createdAt: '2026-11-18T10:00:00.000Z',
  fileURLs: [],
  printingOptions: { pageSize: 'A4', color: 'bw', sided: 'single', copies: 1 },
};
const DIRECTIONS = 'https://www.google.com/maps/dir/?api=1&destination=29.218300,79.513000&travelmode=driving';
const INTENT =
  'intent://#Intent;package=com.rapido.passenger;S.browser_fallback_url=https%3A%2F%2Fplay.google.com%2Fstore%2Fapps%2Fdetails%3Fid%3Dcom.rapido.passenger;end';
const COPIED = 'Shop address copied — paste it as your drop in Rapido';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

async function openOrder(page: Page) {
  await signIn(page, CUSTOMER);
  await api(page, `**/api/orders/${ORDER.orderId}`, { success: true, order: ORDER });
  await api(page, '**/api/chat/**', { success: false });
  // Never leave the test for Rapido or the stores
  await page.route(/rapido\.bike|apps\.apple\.com|play\.google\.com/, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>stub</h1>' }));
  await page.goto(`/orders/${ORDER.orderId}`);
  const row = page.getByTestId('get-there-row');
  await expect(row).toBeVisible();
  return row;
}

test.describe('order detail: get there', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  test('Directions opens Google Maps directions to the shop', async ({ page }) => {
    const row = await openOrder(page);
    const directions = row.getByRole('link', { name: /^Directions to Copy Corner/ });
    await expect(directions).toHaveAttribute('href', DIRECTIONS);
    await expect(directions).toHaveAttribute('target', '_blank');
  });

  test.describe('on Android', () => {
    test.use({ userAgent: ANDROID_UA, viewport: { width: 412, height: 915 } });

    test('Rapido copies the address, then opens the app with an intent', async ({ page }) => {
      const row = await openOrder(page);
      const rapido = row.getByRole('link', { name: /^Ride there with Rapido/ });
      await expect(rapido).toHaveAttribute('href', INTENT);
      await expect(rapido).not.toHaveAttribute('target', /.+/);
      await row.scrollIntoViewIfNeeded();
      await page.screenshot({ path: 'test-results/getthere.png' });
      // Desktop Chromium cannot follow intent:// links; block only the navigation, the click handler still runs
      await page.evaluate(() =>
        document.addEventListener('click', (e) => {
          if ((e.target as Element).closest?.('a[href^="intent:"]')) e.preventDefault();
        }, true)
      );
      await rapido.click();
      await expect(page.getByText(COPIED)).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Copy Corner, Station Road, Haldwani, Uttarakhand, 263139');
    });
  });

  test('on desktop, Rapido links the website in a new tab', async ({ page, browserName }, info) => {
    test.skip(info.project.name === 'mobile', 'the mobile project runs with an Android user agent');
    test.skip(browserName !== 'chromium', 'clipboard permissions are Chromium only');
    const row = await openOrder(page);
    const rapido = row.getByRole('link', { name: /^Ride there with Rapido/ });
    await expect(rapido).toHaveAttribute('href', 'https://www.rapido.bike/');
    const [popup] = await Promise.all([page.waitForEvent('popup'), rapido.click()]);
    await popup.close();
    await expect(page.getByText(COPIED)).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Copy Corner, Station Road');
  });
});
