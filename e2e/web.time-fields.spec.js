import { test } from '@playwright/test';
import { expectQuickTimeFields } from './support/timeFields.js';

test('the arrows of a time field move the seconds by 15, and any second can be typed (#335)', async ({ page }) => {
  await page.goto('/timer/app');
  await page.locator('select').selectOption('Custom');
  await expectQuickTimeFields(page);
});
