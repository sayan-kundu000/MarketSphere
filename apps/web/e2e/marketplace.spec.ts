import { test, expect } from '@playwright/test';

test('customer browses storefront, signs in, checks out, and views order tracking', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Marketplace Catalog')).toBeVisible();
  await expect(page.getByText('AeroPulse ANC Wireless Headphones').first()).toBeVisible();

  // Sign in via 1-click demo role switcher
  await page.getByRole('button', { name: /Sign In \/ Switch Role/i }).click();
  await page.getByRole('button', { name: /Customer \(Aarav\)/i }).click();
  await expect(page.getByText(/Aarav Patel/i)).toBeVisible();

  // Navigate to product detail and add to cart
  await page.getByRole('link', { name: 'VoltHub 11-in-1 Thunderbolt Desk Dock' }).first().click();
  await expect(page.getByRole('heading', { name: 'VoltHub 11-in-1 Thunderbolt Desk Dock' })).toBeVisible();
  await page.getByRole('button', { name: /Add to Cart/i }).click();
  await expect(page.getByText(/Added to cart/i)).toBeVisible();

  // Go to Cart and apply promo
  await page.getByRole('link', { name: /Cart/i }).click();
  await expect(page.getByRole('heading', { name: 'Shopping Cart' })).toBeVisible();
  await page.getByRole('button', { name: /WELCOME10/i }).click();

  // Proceed to Checkout and place order
  await page.getByRole('link', { name: /Proceed to Secure Checkout/i }).click();
  await expect(page.getByRole('heading', { name: /Atomic Checkout/i })).toBeVisible();
  await page.getByRole('button', { name: /Place Order/i }).click();

  // Land on Order Detail
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]+/i);
  await expect(page.getByRole('heading', { name: /MS-202\d-/i })).toBeVisible();
});
