import { expect } from '@playwright/test';

// The time fields of a Custom speech (#335), the same in the web app and the
// Zoom sidebar. The arrows are the browser's own, so they are clicked where the
// browser draws them: stepping is its work, and jsdom has none to test.

/**
 * Click the up or down arrow at the right edge of a number field. The pointer
 * gets there in steps, as a hand moves it: WebKit gives the next moves to the
 * arrows pressed last, and a pointer that jumps from one field's arrows to
 * another's loses its first press.
 */
export async function clickArrow(field, direction) {
  await field.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await field.boundingBox();
  const { mouse } = field.page();
  await mouse.move(x + width - 11, y + height * (direction === 'up' ? 0.3 : 0.7), { steps: 10 });
  await mouse.down();
  await mouse.up();
}

/** The inputs of the row labelled "Green", "Yellow", … on the Timer tab. */
const row = (page, label) =>
  page.locator('div.gap-3').filter({ has: page.getByText(label, { exact: true }) }).locator('input[type="number"]');

const valid = (field) => field.evaluate((input) => input.checkValidity());

/** Needs the Custom role picked, with its times still at 0:30 / 0:45 / 1:00. */
export async function expectQuickTimeFields(page) {
  // min:sec: 1:30 from 0:30 is one press on the minutes; 1:15 is one more on the seconds.
  const [minutes, seconds] = [row(page, 'Green').nth(0), row(page, 'Green').nth(1)];
  await expect(seconds).toHaveValue('30');
  await clickArrow(minutes, 'up');
  await expect(minutes).toHaveValue('1');
  await clickArrow(seconds, 'down');
  await expect(seconds).toHaveValue('15');
  await clickArrow(seconds, 'down');
  await expect(seconds).toHaveValue('0');
  await clickArrow(seconds, 'up');
  await clickArrow(seconds, 'up');
  await clickArrow(seconds, 'up');
  await expect(seconds).toHaveValue('45');

  // Any second can be typed, is kept, and is no mistake to the browser.
  await seconds.fill('20');
  await seconds.blur();
  await expect(seconds).toHaveValue('20');
  expect(await valid(seconds)).toBe(true);
  // From there an arrow goes to the next quarter minute.
  await clickArrow(seconds, 'up');
  await expect(seconds).toHaveValue('30');
  expect(await valid(seconds)).toBe(true);

  // The arrow keys move the same way, and typing after them is still free.
  await seconds.press('ArrowDown');
  await expect(seconds).toHaveValue('15');
  await seconds.fill('7');
  expect(await valid(seconds)).toBe(true);

  // seconds: one number for the whole time.
  await page.getByRole('button', { name: 'seconds', exact: true }).click();
  const total = row(page, 'Red');
  await expect(total).toHaveValue('60');
  await clickArrow(total, 'up');
  await clickArrow(total, 'up');
  await expect(total).toHaveValue('90');
  await total.fill('100');
  await total.blur();
  await expect(total).toHaveValue('100');
  expect(await valid(total)).toBe(true);
}
