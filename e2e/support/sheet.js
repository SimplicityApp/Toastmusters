import { expect } from '@playwright/test';

/**
 * Close a design B sheet (apps/zoom-app/src/b/Sheet.jsx) with Escape.
 *
 * The sheet is drawn first; moving focus into it and listening for Escape
 * happen together in an effect a beat later. Escape in that gap is lost: on a
 * busy CI runner WebKit drew the Cards sheet and took the Escape before the
 * listener was there (zoom.pro-help.spec.js, PR 263). Focus inside the sheet
 * means the listener is in place, so wait for that, then press once.
 *
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} sheet - the sheet's dialog
 */
export async function closeSheetWithEscape(page, sheet) {
  await expect.poll(() => sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
}
