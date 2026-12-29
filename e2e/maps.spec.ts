import { expect, test, type Page } from '@playwright/test';
import { api, CUSTOMER, pdfFile, SHOP, signIn } from './helpers';

/**
 * The order page's shop map (FpMap, MapLibre + OpenFreeMap). No real tiles are fetched: the style
 * is either a tiny local style (map must load, no fallback) or blocked (the fallback must appear).
 */
// serviceWorkers: 'block': requests answered by public/sw.js would bypass page.route.
test.use({ geolocation: { latitude: 29.2183, longitude: 79.513 }, permissions: ['geolocation'], serviceWorkers: 'block' });

/** A valid MapLibre style with no tile sources: renders a plain background. */
const EMPTY_STYLE = { version: 8, name: 'e2e', sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eef2f7' } }] };

async function openShopMap(page: Page) {
  await signIn(page, CUSTOMER);
  await api(page, '**/api/user/profile', { success: true, profile: { name: CUSTOMER.name, email: CUSTOMER.email, phone: '9876543210' } });
  await api(page, '**/api/partners/nearby?**', { success: true, partners: [SHOP], pagination: { totalPages: 1 } });
  await api(page, '**/api/delivery/options?**', { success: true, shop: { fee: 20, etaMinutes: 60, distanceKm: 2.1 }, courier: [] });
  await api(page, '**/api/upload-file', { success: true, receipt: 'signed-receipt-1', pageCount: 3 });
  await page.goto('/order');
  await page.locator('input[type=file]').setInputFiles(await pdfFile('notes.pdf', 3));
  await expect(page.getByRole('listitem').filter({ hasText: SHOP.businessName })).toBeVisible();
  await page.getByRole('tab', { name: 'Map' }).click();
  await expect(page.getByTestId('fp-map')).toBeVisible();
}

test.describe('order page map', () => {
  test('renders the map shell with the shop marker and attribution', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('https://tiles.openfreemap.org/**', (route) =>
      route.request().url().includes('/styles/')
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(EMPTY_STYLE) })
        : route.abort()
    );
    const styles: string[] = [];
    page.on('request', (r) => {
      if (r.url().startsWith('https://tiles.openfreemap.org/styles/')) styles.push(r.url());
    });
    await openShopMap(page);
    await expect(page.getByTestId('fp-map-canvas')).toHaveAttribute('data-ready', 'true');
    // The map box must have a real size: MapLibre's CSS once collapsed it to 0 px tall
    const size = await page.getByTestId('fp-map-canvas').boundingBox();
    expect(size?.height ?? 0).toBeGreaterThan(100);
    expect(size?.width ?? 0).toBeGreaterThan(100);
    expect(styles).toEqual(['https://tiles.openfreemap.org/styles/liberty']);
    await expect(page.getByTestId('fp-map-fallback')).toHaveCount(0);
    await expect(page.getByRole('button', { name: new RegExp(SHOP.businessName) })).toBeVisible();
    await expect(page.getByTestId('fp-map')).toContainText('OpenStreetMap contributors');
    expect(errors).toEqual([]);
  });

  test('shows the address fallback when the map style cannot load', async ({ page }) => {
    await page.route('https://tiles.openfreemap.org/**', (route) => route.abort());
    await openShopMap(page);
    const fallback = page.getByTestId('fp-map-fallback');
    await expect(fallback).toBeVisible();
    await expect(fallback).toContainText('The map could not load.');
    // The list view still works.
    await page.getByRole('tab', { name: 'List' }).click();
    await expect(page.getByRole('listitem').filter({ hasText: SHOP.businessName })).toBeVisible();
  });
});
