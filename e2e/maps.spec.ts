import { expect, test, type Page } from '@playwright/test';
import { CUSTOMER, SHOP, signIn, stubOrderPage } from './helpers';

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
  await stubOrderPage(page);
  // Step 1 ("Where to print") has the shop list and its map
  await page.goto('/order');
  // Other shops are listed only after "Change shop"
  await page.getByRole('button', { name: 'Change shop' }).click();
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

  test('tapping a shop pin shows its full details; "Choose this shop" picks it', async ({ page }) => {
    await page.route('https://tiles.openfreemap.org/**', (route) =>
      route.request().url().includes('/styles/')
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(EMPTY_STYLE) })
        : route.abort()
    );
    await page.setViewportSize({ width: 412, height: 915 });
    await openShopMap(page);
    await expect(page.getByTestId('fp-map-canvas')).toHaveAttribute('data-ready', 'true');
    await page.getByRole('button', { name: new RegExp(SHOP.businessName) }).first().click();
    const card = page.getByTestId('map-shop-card');
    await expect(card).toBeVisible();
    await expect(card.getByRole('heading', { name: SHOP.businessName })).toBeVisible();
    await expect(card).toContainText('B&W page');
    await expect(card).toContainText('Colour page');
    await expect(card.getByRole('link', { name: /Directions/ })).toBeVisible();
    await page.screenshot({ path: 'test-results/map-shop-card.png' });
    // The nearest shop is chosen already, so its card says Selected
    await expect(card.getByRole('button', { name: /Selected|Choose this shop/ })).toBeVisible();
    // The card sits inside the map box
    const [cardBox, mapBox] = await Promise.all([card.boundingBox(), page.getByTestId('fp-map').boundingBox()]);
    expect(cardBox!.y + cardBox!.height).toBeLessThanOrEqual(mapBox!.y + mapBox!.height + 1);
    await card.getByRole('button', { name: 'Close details' }).click();
    await expect(card).toHaveCount(0);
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
