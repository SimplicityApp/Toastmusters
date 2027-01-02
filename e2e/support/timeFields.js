import { expect } from '@playwright/test';
import { elapse } from './clock.js';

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

/** The width of Zoom's panel, and a little over; phones are about as wide. */
export const PANEL_WIDTHS = [360, 400];

/**
 * In the open Edit Timing Rules window, no time field is over another or out of
 * its role's box, and each one's arrows can be clicked, in both formats (#347).
 */
export async function expectRulesFieldsApart(page) {
  const role = page.locator('div.rounded-lg').filter({ has: page.getByRole('heading', { name: 'Short Roles', exact: true }) }).last();
  const fields = role.locator('input[type="number"]');

  for (const [mode, count] of [['min:sec', 8], ['seconds', 4]]) {
    await page.getByRole('button', { name: mode, exact: true }).last().click();
    await expect(fields).toHaveCount(count);

    const card = await role.boundingBox();
    const boxes = await Promise.all((await fields.all()).map((field) => field.boundingBox()));
    for (const [i, a] of boxes.entries()) {
      expect(a.x, `${mode}: field ${i} starts in the box`).toBeGreaterThanOrEqual(card.x);
      expect(a.x + a.width, `${mode}: field ${i} ends in the box`).toBeLessThanOrEqual(card.x + card.width);
      for (const [j, b] of boxes.entries()) {
        if (j <= i) continue;
        const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
        expect(apart, `${mode}: fields ${i} and ${j} are apart`).toBe(true);
      }
    }

    // An arrow under another field would change that one instead. Down from 0 does nothing, so 0 goes up.
    for (const field of await fields.all()) {
      const before = await field.inputValue();
      await clickArrow(field, before === '0' ? 'up' : 'down');
      await expect(field).not.toHaveValue(before);
    }
  }
}

/** A block with a min:sec | seconds switch and its time fields: both are in this format. */
async function expectFormat(block, format, fields) {
  const other = format === 'seconds' ? 'min:sec' : 'seconds';
  await expect(block.getByRole('button', { name: format, exact: true })).toHaveClass(/bg-blue-500/);
  await expect(block.getByRole('button', { name: other, exact: true })).not.toHaveClass(/bg-blue-500/);
  await expect(block.locator('input[type="number"]')).toHaveCount(format === 'seconds' ? fields : fields * 2);
}

/**
 * The time format is one choice (#348): changed in the Edit Timing Rules window,
 * on the Timer tab or in the Agenda tab's form, it changes in all three. The same
 * in the web app and the Zoom app's old look. Needs the Timer tab open.
 */
export async function expectOneTimeFormat(page) {
  const custom = page.locator('div.bg-gray-50').filter({ has: page.getByRole('heading', { name: 'Custom Timing Rules' }) });
  const rules = page.locator('div.max-w-2xl').filter({ has: page.getByRole('heading', { name: 'Edit Timing Rules' }) });
  const pick = (block, format) => block.getByRole('button', { name: format, exact: true }).click();
  const openRules = () => page.getByRole('link', { name: 'Edit timing rules' }).click();
  const closeRules = () => rules.getByRole('button', { name: 'Cancel', exact: true }).click();
  // Custom is in the window too, with the same four times as the tab.
  const ROLES = 8;

  await page.locator('select').selectOption('Custom');
  await expectFormat(custom, 'min:sec', 4);

  // The window tells the tab under it at once, and Cancel does not take it back.
  await openRules();
  await pick(rules, 'seconds');
  await expectFormat(rules, 'seconds', ROLES * 4);
  await expectFormat(custom, 'seconds', 4);
  await closeRules();
  await expectFormat(custom, 'seconds', 4);

  // The tab tells the window.
  await pick(custom, 'min:sec');
  await expectFormat(custom, 'min:sec', 4);
  await openRules();
  await expectFormat(rules, 'min:sec', ROLES * 4);
  await pick(rules, 'seconds');
  await closeRules();

  // And the Agenda tab's form, both ways.
  await page.getByRole('button', { name: 'AGENDA' }).click();
  await page.getByRole('button', { name: 'Add Item' }).click();
  await page.locator('.fixed select').selectOption('Custom');
  await expectFormat(custom, 'seconds', 4);
  await pick(custom, 'min:sec');
  await expectFormat(custom, 'min:sec', 4);
  await page.locator('.fixed').getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'LIVE' }).click();
  await page.locator('select').selectOption('Custom');
  await expectFormat(custom, 'min:sec', 4);

  // Remembered after a reload.
  await pick(custom, 'seconds');
  await page.reload();
  await page.locator('select').selectOption('Custom');
  await expectFormat(custom, 'seconds', 4);
}

/**
 * Times set by hand for the Custom role stay after another tab was open (#379):
 * in the fields, on the card before START, and for the speech START begins. The
 * same in the web app and the Zoom app's old look. Needs the Timer tab open.
 * `showPanel` brings the panel back after START, which puts it away on the web.
 */
export async function expectCustomTimesStay(page, showPanel = async () => {}) {
  const times = { Green: '15', Yellow: '30', Red: '45' };
  const card = page.getByText('Blue phase (ends at 00:15)');
  await page.locator('select').selectOption('Custom');
  await page.getByRole('button', { name: 'seconds', exact: true }).click();
  for (const [label, seconds] of Object.entries(times)) await row(page, label).fill(seconds);

  await page.getByRole('button', { name: 'REPORT' }).click();
  await expect(page.locator('select')).toHaveCount(0);
  await page.getByRole('button', { name: 'LIVE' }).click();

  for (const [label, seconds] of Object.entries(times)) await expect(row(page, label)).toHaveValue(seconds);
  await expect(card).toBeVisible();
  await page.getByRole('button', { name: 'START' }).click();
  await showPanel();
  await expect(page.getByRole('button', { name: 'STOP' })).toBeVisible();
  await expect(card).toBeVisible();
}

/**
 * A Custom time changed during its speech (#384): the clock runs on, the card takes
 * the new times once the typing pauses, never half-typed or out-of-order ones, and
 * the report row has them. The same in the web app and the Zoom app's old look.
 * Needs `page.clock.install()` and the Timer tab open. `showPanel` as above.
 */
export async function expectCustomChangeKeepsSpeech(page, showPanel = async () => {}) {
  const phase = page.getByText(/^(Blue|Green|Yellow|Red) phase/);
  const type = async (label, seconds) => {
    await row(page, label).selectText();
    await row(page, label).pressSequentially(seconds, { delay: 200 });
  };
  await page.locator('select').selectOption('Custom');
  await page.getByRole('button', { name: 'seconds', exact: true }).click();
  await page.getByPlaceholder('Type speaker name...').fill('Ana');
  await page.getByRole('button', { name: 'START' }).click();
  await showPanel();
  await elapse(page, 20_000);
  await expect(phase).toHaveText('Blue phase (ends at 00:30)');

  // Every text the card shows from here on. 2, on the way to 25, is already passed.
  await phase.evaluate((card) => {
    window.__phases = [];
    new MutationObserver(() => window.__phases.push(card.textContent)).observe(card, { characterData: true, childList: true, subtree: true });
  });
  await type('Green', '25');
  await expect(page.getByRole('button', { name: 'STOP' })).toBeVisible();
  await expect(phase).toHaveText('Blue phase (ends at 00:25)');
  expect(await page.evaluate(() => window.__phases)).toEqual(['Blue phase (ends at 00:25)']);

  // Yellow before Green waits in its field; with Green before it, both are passed.
  await type('Yellow', '10');
  await elapse(page, 1500);
  await expect(row(page, 'Yellow')).toHaveValue('10');
  await expect(phase).toHaveText('Blue phase (ends at 00:25)');
  await type('Green', '5');
  await expect(phase).toHaveText('Yellow phase (ends at 01:00)');

  await expect(page.getByRole('button', { name: 'STOP' })).toBeVisible();
  await page.getByRole('button', { name: 'FINISH' }).click();
  const reports = await page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_reports')));
  expect(reports).toMatchObject([{ name: 'Ana', role: 'Custom', color: 'yellow', comments: '', disqualified: false }]);
  expect(reports[0].duration).toMatch(/^00:[23]\d$/);
}
