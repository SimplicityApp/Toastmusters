import { test, expect } from '@playwright/test';
import { PANEL_WIDTHS, expectCustomChangeKeepsSpeech, expectCustomTimesStay, expectOneTimeFormat, expectQuickTimeFields, expectRulesFieldsApart } from './support/timeFields.js';

test('the arrows of a time field move the seconds by 15, and any second can be typed (#335)', async ({ page }) => {
  await page.goto('/zoom/');
  await page.locator('select').selectOption('Custom');
  await expectQuickTimeFields(page);
});

for (const width of PANEL_WIDTHS) {
  test(`the time fields in Edit Timing Rules are apart on a ${width}px Zoom panel (#347)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 });
    await page.goto('/zoom/');
    await page.getByRole('link', { name: 'Edit timing rules' }).click();
    await expect(page.getByRole('heading', { name: 'Edit Timing Rules' })).toBeVisible();
    await expectRulesFieldsApart(page);
  });
}

test('the time format changes in the rules window, on the Timer tab and in the Agenda tab together (#348)', async ({ page }) => {
  await page.goto('/zoom/');
  await expectOneTimeFormat(page);
});

test('times set for the Custom role stay after another tab was open (#379)', async ({ page }) => {
  await page.goto('/zoom/');
  await expectCustomTimesStay(page);
});

test('a Custom time changed during the speech applies to it, and the clock runs on (#384)', async ({ page }) => {
  await page.clock.install();
  await page.goto('/zoom/');
  await expectCustomChangeKeepsSpeech(page);
});

test('a Custom time typed right before the app reloads comes back with the speech (#384)', async ({ page }) => {
  const red = page.locator('[data-ph-capture-attribute-control="time-red-seconds"]');
  await page.goto('/zoom/');
  await page.locator('select').selectOption('Custom');
  await page.getByRole('button', { name: 'seconds', exact: true }).click();
  await page.getByRole('button', { name: 'START' }).click();
  await expect(page.getByRole('button', { name: 'STOP' })).toBeVisible();
  await red.fill('90');
  await page.reload();
  await expect(page.getByRole('button', { name: 'STOP' })).toBeVisible();
  await expect(red).toHaveValue('90');
});
