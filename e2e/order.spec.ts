import { expect, test, type Page } from '@playwright/test';
import { api, PAYMENT_URL, pdfFile, pngFile, SHOP, SHOP_PRODUCTS, signIn, CUSTOMER, step, stubOrderPage, stubPaymentPage, visibleButton } from './helpers';

test.use({ geolocation: { latitude: 29.2183, longitude: 79.513 }, permissions: ['geolocation'] });

const stubOrderApis = (page: Page, opts: { phone?: string } = {}) => stubOrderPage(page, opts);

/** Steps 1–3: keep the nearest shop, add a PDF, keep the options; ends on "Pickup & pay". */
async function toPickup(page: Page, name: string, pages: number) {
  await expect(page.getByTestId('selected-shop')).toContainText(SHOP.businessName);
  await visibleButton(page, 'Continue').click();
  await page.locator('input[type=file]').setInputFiles(await pdfFile(name, pages));
  // The file stays on "What to print" with its defaults; Continue twice keeps them
  await expect(page.getByRole('button', { name: `Remove ${name}` })).toBeVisible();
  await visibleButton(page, 'Continue').click();
  await expect(page.getByRole('heading', { name: /How to print/ })).toBeFocused();
  await visibleButton(page, 'Continue').click();
  await expect(page.getByRole('heading', { name: /Pickup & pay/ })).toBeFocused();
}

/** The Pay button: the summary one on desktop, the sticky bar on mobile. */
const payButton = (page: Page) => page.getByRole('button', { name: /^(Pay|Sign in to pay)/ }).locator('visible=true').first();

test.describe('ordering prints', () => {
  test('upload, choose a shop, pick up, and go to payment', async ({ page }) => {
    await signIn(page, CUSTOMER);
    const { uploads } = await stubOrderApis(page);
    const checkout = await api(page, '**/api/checkout', (req) => {
      const body = req.postDataJSON();
      return { success: true, orderId: 'FP1001', paymentUrl: PAYMENT_URL, amounts: { total: Math.round(body.files.length * 3 * 2 * 1.03 * 100) } };
    });
    await stubPaymentPage(page);

    await page.goto('/order');
    await toPickup(page, 'notes.pdf', 3);
    // Priced for this document: 3 pages × ₹2 + 3%
    await expect(page.getByTestId('order-total')).toHaveText('₹6.18');

    await expect(page.getByRole('radio', { name: /Pick up from the shop/ })).toHaveAttribute('aria-checked', 'true');
    await payButton(page).click();

    await page.waitForURL(PAYMENT_URL);
    expect(uploads).toHaveLength(1);
    expect(checkout).toHaveLength(1);
    const body = checkout[0].body as { files: Array<{ receipt: string; copies: number }>; delivery: { type: string; partnerId: string } };
    expect(body.files[0].receipt).toBe('signed-receipt-1');
    expect(body.delivery).toMatchObject({ type: 'pickup', partnerId: SHOP._id });
  });

  test('shop delivery sends the address and the shop as the deliverer', async ({ page }) => {
    await signIn(page, CUSTOMER);
    await stubOrderApis(page);
    const checkout = await api(page, '**/api/checkout', { success: true, orderId: 'FP1002', paymentUrl: PAYMENT_URL, amounts: { total: 2678 } });
    await stubPaymentPage(page);

    await page.goto('/order');
    await toPickup(page, 'report.pdf', 3);

    await page.getByRole('radio', { name: /Deliver to me/ }).click();
    await page.getByLabel('Recipient name').fill('Riya Sharma');
    await page.getByLabel('Recipient mobile').fill('9876543210');
    await page.getByLabel('Flat, house or building').fill('Flat 4, Green Residency');
    await page.getByLabel('Street and area').fill('Nainital Road, Kathgodam');
    await page.getByLabel('Pincode').fill('263139');
    await page.getByLabel('City').fill('Haldwani');
    await page.getByLabel('State').fill('Uttarakhand');
    await expect(page.getByRole('radio', { name: /Delivered by the shop/ })).toHaveAttribute('aria-checked', 'true');

    await payButton(page).click();
    await page.waitForURL(PAYMENT_URL);
    const delivery = (checkout[0].body as { delivery: Record<string, unknown> }).delivery;
    expect(delivery).toMatchObject({ type: 'delivery', speed: 'shop', partnerId: SHOP._id, pinCode: '263139', city: 'Haldwani' });
  });

  test('signed-out visitors are asked to sign in, and keep their files', async ({ page }) => {
    await signIn(page, null);
    await stubOrderApis(page);
    await page.goto('/order');
    await toPickup(page, 'notes.pdf', 2);
    await page.getByRole('button', { name: /^Sign in and pay/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Sign in to continue' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByText('notes.pdf').first()).toBeVisible();
  });

  test('a customer without a phone number is asked for one before paying', async ({ page }) => {
    await signIn(page, CUSTOMER);
    await stubOrderApis(page, { phone: '' });
    const saved = await api(page, '**/api/user/update-phone', { success: true, phone: '+919876543210' });
    await page.goto('/order');
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Add your phone number' })).toBeVisible();
    await dialog.getByLabel('Mobile number').fill('98765 43210');
    await dialog.getByRole('button', { name: 'Save and continue' }).click();
    await expect(dialog).toBeHidden();
    expect(saved[0].body).toEqual({ phone: '+919876543210' });
  });
});

/** A shop with a cheaper double-sided rate (12 pages: ₹24 single, ₹18 double) and ID card copies. */
const SMART_SHOP = {
  ...SHOP,
  pricing: { printing: { a4: { blackAndWhite: { singleSided: 2, doubleSided: 1.5 }, color: { singleSided: 10, doubleSided: 8 } } }, binding: { spiral: 30 } },
};
const sheetsOption = [{ key: 'perSheet', label: 'Cards per sheet', type: 'choice', choices: [{ value: 1, label: '1 per sheet' }], default: 1 }];
const SMART_PRODUCTS = [
  ...SHOP_PRODUCTS,
  { id: 'passport_photo', label: 'Passport photos', description: 'Passport photos', unit: 'sheet', category: 'photo', icon: 'SquareUser', fromPrice: 50, options: sheetsOption },
  { id: 'id_card_copy', label: 'ID card copy', description: 'Front and back', unit: 'sheet', category: 'photo', icon: 'IdCard', fromPrice: 10, options: sheetsOption },
];
const onPhone = (project: string) => project === 'mobile';

/** Opens /order at "What to print" with SMART_SHOP chosen. */
async function toFiles(page: Page) {
  await signIn(page, null);
  await stubOrderPage(page, { partners: [SMART_SHOP] });
  await api(page, '**/api/partners/*/catalog', { success: true, products: SMART_PRODUCTS });
  await page.goto('/order');
  await expect(page.getByTestId('selected-shop')).toContainText(SHOP.businessName);
  await visibleButton(page, 'Continue').click();
  await expect(page.getByRole('heading', { name: /What to print/ })).toBeFocused();
}

test.describe('step 2: upload and smart defaults', () => {
  test('is one upload box with chat and template links', async ({ page }, info) => {
    await toFiles(page);
    const files = step(page, 'files');
    await expect(files.getByTestId('file-dropzone')).toContainText('Upload files');
    await expect(files.getByTestId('file-dropzone')).toContainText('PDF, Word or photos · up to 50 MB each');
    await expect(files.getByRole('button', { name: 'Choose files' })).toBeVisible();
    await expect(files.getByRole('link', { name: 'Order in chat' })).toHaveAttribute('href', /^\/chat/);
    await expect(files.getByRole('link', { name: 'Fill a template' })).toHaveAttribute('href', '/templates');
    await expect(files.getByTestId('no-file-links')).toHaveText('No file? Order in chat · Fill a template');
    // The old cards are gone
    await expect(page.getByRole('button', { name: /Photos & ID cards/ })).toHaveCount(0);
    await expect(page.getByRole('link', { name: /Make from a template/ })).toHaveCount(0);
    if (onPhone(info.project.name)) {
      await page.setViewportSize({ width: 412, height: 915 });
      await page.screenshot({ path: 'test-results/smart-step2-empty.png' });
    }
  });

  test('a 12-page PDF gets the cheapest defaults and a "both sides" suggestion that Apply switches on', async ({ page }, info) => {
    await toFiles(page);
    await page.locator('input[type=file]').setInputFiles(await pdfFile('notes.pdf', 12));
    const row = page.getByTestId('smart-file');
    await expect(row.getByTestId('default-chips')).toHaveText(/A4\s*B&W\s*1-sided\s*12 pages/);
    const suggestion = row.getByTestId('suggestion-duplex');
    await expect(suggestion).toContainText('Print on both sides · save ₹6');
    // No colour on these pages, and 12 pages is too few for binding
    await expect(row.getByTestId('suggestion-color')).toHaveCount(0);
    await expect(row.getByTestId('suggestion-binding')).toHaveCount(0);
    await expect(visibleButton(page, 'Continue')).toBeEnabled();
    if (onPhone(info.project.name)) {
      await page.setViewportSize({ width: 412, height: 915 });
      await row.scrollIntoViewIfNeeded();
      await page.screenshot({ path: 'test-results/smart-step2-pdf.png' });
    }
    await row.getByRole('button', { name: 'Apply: Print on both sides, saves ₹6' }).click();
    await expect(row.getByTestId('default-chips')).toContainText('2-sided');
    await expect(suggestion).toHaveCount(0);
    // Step 3 shows the same option
    await visibleButton(page, 'Continue').click();
    await expect(page.getByRole('radiogroup', { name: 'Sides' }).getByRole('radio', { name: 'Double-sided' })).toHaveAttribute('aria-checked', 'true');
  });

  test('a dismissed suggestion stays hidden', async ({ page }) => {
    await toFiles(page);
    await page.locator('input[type=file]').setInputFiles(await pdfFile('notes.pdf', 12));
    const row = page.getByTestId('smart-file');
    await row.getByRole('button', { name: /^Dismiss: Print on both sides/ }).click();
    await expect(row.getByTestId('suggestion-duplex')).toHaveCount(0);
    await expect(row.getByTestId('default-chips')).toContainText('1-sided');
  });

  test('an ID-card-sized photo preselects "ID card"', async ({ page }, info) => {
    await toFiles(page);
    await page.locator('input[type=file]').setInputFiles(pngFile('aadhaar.png', 856, 540));
    const choices = page.getByRole('group', { name: 'Print aadhaar.png as' });
    await expect(choices.getByRole('button', { name: 'ID card' })).toHaveAttribute('aria-pressed', 'true');
    await expect(choices.getByRole('button', { name: 'Passport photo' })).toHaveAttribute('aria-pressed', 'false');
    await expect(choices.getByRole('button', { name: 'Print as document' })).toHaveAttribute('aria-pressed', 'false');
    // Mini prints are not offered by this shop
    await expect(choices.getByRole('button', { name: 'Mini prints' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Make ID card sheet/ })).toBeVisible();
    if (onPhone(info.project.name)) {
      await page.setViewportSize({ width: 412, height: 915 });
      await choices.scrollIntoViewIfNeeded();
      await page.screenshot({ path: 'test-results/smart-step2-idcard.png' });
    }
    // "Print as document" keeps it as a normal A4 print
    await choices.getByRole('button', { name: 'Print as document' }).click();
    await expect(choices.getByRole('button', { name: 'Print as document' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('default-chips')).toHaveText(/A4\s*B&W\s*1-sided\s*1 page/);
  });
});

