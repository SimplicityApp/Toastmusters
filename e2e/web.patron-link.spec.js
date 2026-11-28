import { test, expect } from '@playwright/test';

// #160: a low-key "Buy me a coffee" patron link beside Pro. A thank-you only:
// it unlocks nothing, and opens the owner's Buy Me a Coffee page in a new tab.
// The Worker's /coffee redirect (for the Zoom app) is proven in
// worker/routing.test.js; the static pages in apps/web/src/staticPages.patron.test.js.

const PATRON_URL = 'https://buymeacoffee.com/shuhao';

test('the landing page footer links to Buy Me a Coffee in a new tab', async ({ page }) => {
  await page.goto('/');
  const link = page.locator('footer').getByRole('link', { name: 'Buy me a coffee' });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', PATRON_URL);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
});

test('the web timer footer has it after "Leave a Review", with the other links still there', async ({ page }) => {
  await page.goto('/timer/app');
  const footer = page.locator('footer');
  const link = footer.getByRole('link', { name: /buy me a coffee/i });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', PATRON_URL);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  await expect(footer.locator('a, button')).toHaveText(['Add to Zoom', 'Send Us Feedback', 'Leave a Review', 'Buy me a coffee']);
});
