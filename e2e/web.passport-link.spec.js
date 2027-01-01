import { test, expect } from '@playwright/test';

// The quiet footer link to Speaker Passport, the suite's product on its own
// host. It counts a visit only when `from` is exactly `timer`. The Worker's
// /passport redirect is proven in worker/routing.test.js, the other static
// pages in apps/web/src/staticPages.passport.test.js, and Table Topics' link in
// e2e/tabletopics.footer.spec.js.

const PASSPORT_URL = 'https://passport.toastmusters.com/?from=timer';

for (const width of [1280, 390]) {
  for (const path of ['/', '/toastmasters-timing-chart.html']) {
    test(`${path} links to Speaker Passport in its footer at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(path);
      const link = page.locator('footer').getByRole('link', { name: 'Speaker Passport' });
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute('href', PASSPORT_URL);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  }
}

test('the web timer screen has no Speaker Passport link', async ({ page }) => {
  await page.goto('/timer/app');
  await expect(page.locator('footer').getByRole('link', { name: 'Add to Zoom' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Speaker Passport' })).toHaveCount(0);
});
