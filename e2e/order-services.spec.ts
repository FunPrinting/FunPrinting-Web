import { expect, test, type Page } from '@playwright/test';
import { api, pdfFile, signIn } from './helpers';

/** Step 1 of /order: the service cards (src/components/order/ServiceStep.tsx). */

test.use({ geolocation: { latitude: 29.2183, longitude: 79.513 }, permissions: ['geolocation'] });

const CODE = 'K7M2QP';
const QR_SHOP = {
  id: '64b000000000000000000b01',
  code: CODE,
  name: 'Copy Corner Station Road',
  address: { street: 'Station Road', city: 'Haldwani' },
  location: null,
  openHours: null,
  partnerId: '64b000000000000000000a01',
  businessName: 'Copy Corner',
};
const options = [{ key: 'copies', label: 'Copies', type: 'number', min: 1, max: 100, default: 1 }];
const PRODUCTS = [
  { id: 'print_a4', label: 'A4 printing', description: 'Documents on A4 paper', unit: 'page', category: 'document', icon: 'FileText', fromPrice: 2, options },
  { id: 'print_a3', label: 'A3 printing', description: 'Posters on A3 paper', unit: 'page', category: 'document', icon: 'Printer', fromPrice: 4, options },
  { id: 'binding_spiral', label: 'Spiral binding', description: 'Plastic spiral', unit: 'book', category: 'finishing', icon: 'BookOpen', fromPrice: 30, options: [] },
];

const services = (page: Page) => page.getByRole('radiogroup', { name: 'Choose a service' });

async function stubCommon(page: Page) {
  await signIn(page, null);
  // The shop list (ShopPicker) has no shops near the customer
  await api(page, '**/api/partners/nearby?**', { success: true, partners: [], pagination: { totalPages: 1 } });
}

test.describe('choosing a service', () => {
  test('a QR shop shows only its services, and A3 presets the paper of new files', async ({ page }) => {
    await stubCommon(page);
    await api(page, `**/api/shops/${CODE}`, { success: true, shop: QR_SHOP, products: PRODUCTS });
    await page.goto(`/order?shop=${CODE}`);

    await expect(page.getByText('Printing at').first()).toContainText(QR_SHOP.name);
    const cards = services(page).getByRole('radio');
    // Spiral binding is an option on each file, not a service card
    await expect(cards).toHaveCount(2);
    await expect(services(page).getByRole('radio', { name: /Spiral/ })).toHaveCount(0);
    await expect(services(page).getByRole('group', { name: 'Photo' })).toHaveCount(0);

    const a3 = services(page).getByRole('radio', { name: /A3 printing/ });
    await expect(a3).toContainText('297 × 420 mm');
    await expect(a3).toContainText('from ₹4/page');
    await a3.click();
    await expect(a3).toHaveAttribute('aria-checked', 'true');
    await expect(services(page).getByRole('radio', { name: /A4 printing/ })).toHaveAttribute('aria-checked', 'false');

    await expect(page.getByRole('button', { name: 'Choose files' }).first()).toBeEnabled();
    await page.locator('input[type=file]').setInputFiles(await pdfFile('poster.pdf', 2));
    // The file card shows the name split into name and extension; its remove button has the full name
    await expect(page.getByRole('button', { name: 'Remove poster.pdf' })).toBeVisible();
    // The shop offers spiral binding only, so that is the binding option on the file
    await expect(page.getByRole('radio', { name: 'Spiral +₹30/copy' })).toBeVisible();
    await expect(page.getByRole('radio', { name: /Perfect/ })).toHaveCount(0);
    const paper = page.getByRole('radiogroup', { name: 'Paper size' });
    await expect(paper.getByRole('radio', { name: 'A3', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(paper.getByRole('radio', { name: 'A4', exact: true })).toHaveAttribute('aria-checked', 'false');
  });

  test('without a shop every service is shown, without prices, and a shop is suggested', async ({ page }) => {
    await stubCommon(page);
    await page.goto('/order');

    await expect(page.getByText('Choose a shop to see prices.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Choose a shop' })).toBeVisible();
    const cards = services(page).getByRole('radio');
    await expect(cards).toHaveCount(6);
    await expect(services(page)).not.toContainText('from ₹');
    for (const section of ['Documents', 'Photo']) await expect(services(page).getByRole('group', { name: section })).toBeVisible();

    // Still selectable; arrow keys move the choice
    const a3 = services(page).getByRole('radio', { name: /A3/ });
    await a3.click();
    await expect(a3).toHaveAttribute('aria-checked', 'true');
    await a3.press('ArrowRight');
    await expect(services(page).getByRole('radio', { name: /Legal/ })).toHaveAttribute('aria-checked', 'true');

    // A photo service switches the main button to the photo builder
    await services(page).getByRole('radio', { name: /Passport photos/ }).click();
    await expect(page.getByRole('button', { name: 'Choose photos' })).toBeVisible();
  });

  test('a typed shop code opens that shop', async ({ page }) => {
    await stubCommon(page);
    await api(page, `**/api/shops/${CODE}`, { success: true, shop: QR_SHOP, products: PRODUCTS });
    await page.goto('/order');

    await page.getByRole('button', { name: 'Scan shop QR' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Or type the shop code').fill('k7m2qp');
    await dialog.getByRole('button', { name: 'Go' }).click();
    await page.waitForURL(`**/order?shop=${CODE}`);
    await expect(page.getByText('Printing at').first()).toContainText(QR_SHOP.name);
    await expect(services(page).getByRole('radio')).toHaveCount(2);
  });
});
