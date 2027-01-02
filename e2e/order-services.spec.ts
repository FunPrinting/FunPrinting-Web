import { expect, test, type Page } from '@playwright/test';
import { api, CUSTOMER, pdfFile, SHOP, SHOP_PRODUCTS, signIn, step, stubOrderPage, visibleButton } from './helpers';

/** The four steps of /order (src/app/order/page.tsx, src/lib/order/steps.ts). */

test.use({ geolocation: { latitude: 29.2183, longitude: 79.513 }, permissions: ['geolocation'] });

const CODE = 'K7M2QP';
const QR_SHOP = {
  id: '64b000000000000000000b01',
  code: CODE,
  name: 'Copy Corner Station Road',
  address: { street: 'Station Road', city: 'Haldwani' },
  location: null,
  openHours: null,
  partnerId: SHOP._id,
  businessName: 'Copy Corner',
};

const activeStep = (page: Page) => page.getByRole('navigation', { name: 'Order progress' }).locator('li[aria-current="step"]');

async function stubQrShop(page: Page) {
  await api(page, `**/api/shops/${CODE}`, { success: true, shop: QR_SHOP, products: SHOP_PRODUCTS });
}

test.describe('the 4-step order flow', () => {
  test('a QR link opens at "What to print" with the shop filled in and step 1 collapsed', async ({ page }) => {
    await signIn(page, null);
    await stubOrderPage(page, { partners: [] });
    await stubQrShop(page);
    await page.goto(`/order?shop=${CODE}`);

    await expect(activeStep(page)).toContainText('What to print');
    await expect(step(page, 'shop')).toHaveAttribute('data-status', 'done');
    await expect(step(page, 'shop').getByTestId('step-shop-summary')).toContainText(QR_SHOP.name);
    await expect(step(page, 'shop').getByRole('button', { name: 'Edit where to print' })).toBeVisible();
    await expect(step(page, 'options')).toHaveAttribute('data-status', 'upcoming');
    await expect(page).toHaveURL(/step=2/);

    // One way to upload, and the other ways to order
    await expect(page.getByRole('button', { name: 'Choose files' })).toHaveCount(1);
    await expect(page.getByRole('link', { name: /Order in chat/ })).toHaveAttribute('href', `/chat?shop=${CODE}`);
    await expect(page.getByRole('link', { name: 'Fill a template' })).toHaveAttribute('href', '/templates');
    // Step 2 is upload only: no photo card
    await expect(page.getByRole('button', { name: /Photos & ID cards/ })).toHaveCount(0);
    // The old service cards are gone
    await expect(page.getByRole('radiogroup', { name: 'Choose a service' })).toHaveCount(0);
  });

  test('without a shop, step 1 shows the nearest shop with its prices and Continue', async ({ page }) => {
    await signIn(page, null);
    await stubOrderPage(page);
    await page.goto('/order');

    await expect(activeStep(page)).toContainText('Where to print');
    const selected = page.getByTestId('selected-shop');
    await expect(selected).toContainText(SHOP.businessName);
    await expect(selected).toContainText('1.4 km');
    await expect(page.getByTestId('shop-prices')).toHaveText('A4 B&W ₹2/page · Colour ₹10/page · A3 ₹4/page · Binding from ₹30');
    // Other shops stay hidden until "Change shop", so step 1 is just the chosen shop and Continue
    await expect(page.getByRole('tab', { name: 'Map' })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Scan shop QR' })).toBeVisible();
    await visibleButton(page, 'Change shop').click();
    await expect(page.getByRole('tab', { name: 'Map' })).toBeVisible();
    await visibleButton(page, 'Hide other shops').click();
    await expect(page.getByRole('tab', { name: 'Map' })).toBeHidden();

    await visibleButton(page, 'Continue').click();
    await expect(activeStep(page)).toContainText('What to print');
    await expect(page.getByRole('heading', { name: /What to print/ })).toBeFocused();
    await expect(step(page, 'shop').getByTestId('step-shop-summary')).toContainText(SHOP.businessName);
  });

  test('adding a PDF stays on "What to print" with its defaults, then Continue shows A4, B&W, single-sided, 1 copy', async ({ page }) => {
    await signIn(page, null);
    await stubOrderPage(page, { partners: [] });
    await stubQrShop(page);
    await page.goto(`/order?shop=${CODE}`);
    await page.locator('input[type=file]').setInputFiles(await pdfFile('notes.pdf', 3));
    await expect(activeStep(page)).toContainText('What to print');
    await expect(page.getByTestId('default-chips')).toHaveText(/A4\s*B&W\s*1-sided\s*3 pages/);
    await visibleButton(page, 'Continue').click();
    await expect(activeStep(page)).toContainText('How to print');
    await expect(page.getByRole('heading', { name: /How to print/ })).toBeFocused();
    await expect(step(page, 'files').getByTestId('step-files-summary')).toHaveText('notes.pdf · 3 pages');
    await expect(page.getByRole('button', { name: 'Remove notes.pdf' })).toBeVisible();
    const paper = page.getByRole('radiogroup', { name: 'Paper size' });
    await expect(paper.getByRole('radio', { name: 'A4', exact: true })).toHaveAttribute('aria-checked', 'true');
    // The shop prints A4 and A3, not Legal
    await expect(paper.getByRole('radio', { name: 'Legal' })).toHaveCount(0);
    await expect(page.getByRole('radiogroup', { name: 'Colour' }).getByRole('radio', { name: 'B&W' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('radiogroup', { name: 'Sides' }).getByRole('radio', { name: 'Single-sided' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByLabel('Copies')).toHaveValue('1');
    // Spiral binding is the shop's only binding
    await expect(page.getByRole('radio', { name: 'Spiral +₹30/copy' })).toBeVisible();

    // Browser back returns to "What to print" and keeps the document
    await page.goBack();
    await expect(activeStep(page)).toContainText('What to print');
    await expect(step(page, 'files').getByRole('button', { name: 'Continue with 1 document' }).or(page.getByTestId('mobile-step-bar').getByRole('button', { name: 'Continue' }))).toBeVisible();
    await page.goForward();
    await expect(activeStep(page)).toContainText('How to print');
    await expect(page.getByRole('button', { name: 'Remove notes.pdf' })).toBeVisible();
  });

  test('a shop link with ?product=print_a3 presets the paper of new files', async ({ page }) => {
    await signIn(page, null);
    await stubOrderPage(page, { partners: [] });
    await stubQrShop(page);
    await page.goto(`/order?shop=${CODE}&product=print_a3`);
    await page.locator('input[type=file]').setInputFiles(await pdfFile('poster.pdf', 2));
    await expect(page.getByTestId('default-chips')).toContainText('A3');
    await visibleButton(page, 'Continue').click();
    const paper = page.getByRole('radiogroup', { name: 'Paper size' });
    await expect(paper.getByRole('radio', { name: 'A3', exact: true })).toHaveAttribute('aria-checked', 'true');
  });

  test('step 4 shows the pickup choice, a slot and the payment options', async ({ page }) => {
    await signIn(page, CUSTOMER);
    await stubOrderPage(page, { cod: true });
    await page.goto('/order');
    await visibleButton(page, 'Continue').click();
    await page.locator('input[type=file]').setInputFiles(await pdfFile('notes.pdf', 3));
    await visibleButton(page, 'Continue').click();
    await expect(activeStep(page)).toContainText('How to print');
    await visibleButton(page, 'Continue').click();

    await expect(activeStep(page)).toContainText('Pickup & pay');
    await expect(page.getByRole('radio', { name: /Pick up from the shop/ })).toHaveAttribute('aria-checked', 'true');
    const methods = page.getByRole('radiogroup', { name: 'Payment method' });
    await expect(methods.getByRole('radio', { name: /Razorpay/ })).toHaveAttribute('aria-checked', 'true');
    await methods.getByRole('radio', { name: /Cash on Pickup/ }).click();
    await expect(methods.getByRole('radio', { name: /Cash on Pickup/ })).toHaveAttribute('aria-checked', 'true');
    await expect(visibleButton(page, /Place COD Order/)).toBeEnabled();
    await expect(step(page, 'options').getByTestId('step-options-summary')).toHaveText('A4 · B&W · Single-sided · 1 copy');
  });

  test('a typed shop code opens that shop and moves on', async ({ page }) => {
    await signIn(page, null);
    await stubOrderPage(page, { partners: [] });
    await stubQrShop(page);
    await page.goto('/order');
    await page.getByRole('button', { name: 'Scan shop QR' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Or type the shop code').fill('k7m2qp');
    await dialog.getByRole('button', { name: 'Go' }).click();
    await expect(activeStep(page)).toContainText('What to print');
    await expect(page).toHaveURL(new RegExp(`shop=${CODE}`));
    await expect(step(page, 'shop').getByTestId('step-shop-summary')).toContainText(QR_SHOP.name);
  });
});
