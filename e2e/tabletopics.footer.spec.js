import { test, expect } from '@playwright/test';

// The Tools list in the Table Topics footer. Speaker Passport counts a visit
// only when `from` is exactly `table-topics`; the site is built and served under
// /tabletopics, so this also proves the base path leaves the link alone.

for (const width of [1280, 390]) {
  for (const path of ['/tabletopics/', '/tabletopics/today/']) {
    test(`${path} lists Speaker Passport with the other tools at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(path);
      const tools = page.locator('footer div', { has: page.getByRole('heading', { name: 'Tools', exact: true }) }).last();
      const link = tools.getByRole('link', { name: 'Speaker Passport' });
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute('href', 'https://passport.toastmusters.com/?from=table-topics');
      await expect(tools.getByRole('link', { name: 'Toastmusters Timer' })).toHaveAttribute('href', 'https://www.toastmusters.com/');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  }
}
