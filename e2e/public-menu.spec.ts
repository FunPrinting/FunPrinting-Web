import { expect, test } from '@playwright/test';
import { CUSTOMER, signIn } from './helpers';

/** Phone menu: account links fold under the name row; My orders and Messages stay visible. */
test.describe('phone menu', () => {
  test.use({ viewport: { width: 412, height: 915 } });

  test('account links are folded by default, toggle with the name row, and the choice is remembered', async ({ page }) => {
    await signIn(page, CUSTOMER);
    await page.goto('/order');
    await page.getByRole('button', { name: 'Open menu' }).click();
    const menu = page.getByRole('dialog');
    const row = menu.getByRole('button', { name: /Riya Sharma/ });
    await expect(row).toHaveAttribute('aria-expanded', 'false');
    await expect(menu.getByRole('link', { name: 'Profile' })).toBeHidden();
    await expect(menu.getByRole('link', { name: 'My orders' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'Messages' })).toBeVisible();
    await expect(menu.getByText('Your Account', { exact: true })).toHaveCount(0);
    await page.screenshot({ path: 'test-results/menu-closed.png' });

    await row.click();
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await expect(menu.getByRole('link', { name: 'Profile' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'My templates' })).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: 'test-results/menu-open.png' });

    await page.reload();
    await page.getByRole('button', { name: 'Open menu' }).click();
    await expect(page.getByRole('dialog').getByRole('button', { name: /Riya Sharma/ })).toHaveAttribute('aria-expanded', 'true');
  });

  test('opens by itself on an account page', async ({ page }) => {
    await signIn(page, CUSTOMER);
    await page.goto('/my-templates');
    await page.getByRole('button', { name: 'Open menu' }).click();
    await expect(page.getByRole('dialog').getByRole('link', { name: 'My templates' })).toBeVisible();
  });

  test('signed out: no account row, sign-in buttons', async ({ page }) => {
    await signIn(page, null);
    await page.goto('/order');
    await page.getByRole('button', { name: 'Open menu' }).click();
    const menu = page.getByRole('dialog');
    await expect(menu.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'Messages' })).toHaveCount(0);
  });
});
