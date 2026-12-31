import { test, expect } from '@playwright/test';
import { elapse } from './support/clock.js';

// The card's colour at each threshold of a speech (packages/shared/timerLogic.js
// calculateStatus, drawn by components/TimerDisplay.jsx and TimerStage.jsx).
// The page's clock is jumped to each phase instead of waiting the 7½ minutes,
// and a screenshot of the card at each phase is attached to the run as an
// artifact: the colours as a reviewer would see them, without committing
// snapshots. Plain browser, Zoom SDK absent: the colour pushed into the video
// is the Zoom-client spec's job.

// Standard Speech, the default role (packages/shared/timingRules.js).
const RULES = { green: 300, yellow: 360, red: 420, graceAfterRed: 30 };
const COLORS = ['blue', 'green', 'yellow', 'red'];

// Each jump lands one second past its threshold. The clock only ever moves
// forward, so a little real time drifting in between jumps keeps every landing
// inside its phase: each phase is a minute wide, the grace half of one.
const PHASES = [
  { name: 'green', at: RULES.green + 1, text: 'Green phase (ends at 06:00)' },
  { name: 'yellow', at: RULES.yellow + 1, text: 'Yellow phase (ends at 07:00)' },
  { name: 'red', at: RULES.red + 1, text: 'Red phase' },
  // Past the grace the card stays red; the report is what marks the speech
  // over time, checked at the end.
  { name: 'over-grace', at: RULES.red + RULES.graceAfterRed + 1, color: 'red', text: 'Red phase' },
];

test.beforeEach(async ({ page }) => {
  await page.clock.install();
});

/**
 * The Live tab with the default role picked. The tab is a lazy chunk
 * (App.jsx), and on a cold dev server with the other workers loading it at
 * the same time it can take longer than an assertion's 5 s to arrive.
 */
async function openLiveTab(page) {
  await page.goto('/zoom/');
  await expect(page.locator('select')).toHaveValue('Standard Speech', { timeout: 30_000 });
}

/** The card carries exactly the one status colour class. */
async function expectColor(card, color) {
  await expect(card).toHaveClass(new RegExp(`\\bbg-${color}-500\\b`));
  for (const other of COLORS.filter((c) => c !== color)) {
    await expect(card).not.toHaveClass(new RegExp(`\\bbg-${other}-500\\b`));
  }
}

/** The MM:SS the card shows, in seconds. */
async function shownSeconds(readout) {
  const text = await readout.textContent();
  const [mm, ss] = text.trim().split(':').map(Number);
  return mm * 60 + ss;
}

/** The card as painted, with its 300 ms colour transition run to the end. */
async function attach(testInfo, name, locator) {
  const body = await locator.screenshot({ animations: 'disabled' });
  await testInfo.attach(name, { body, contentType: 'image/png' });
}

/**
 * Jump through the phases from a card that has just been started: assert the
 * colour, the phase text and the readout at each, and attach the screenshot.
 */
async function walkPhases(page, testInfo, { card, readout, prefix }) {
  for (const phase of PHASES) {
    // From where the readout is now, not from the last target: the real time
    // the assertions took has moved the clock on too, and would add up.
    await elapse(page, (phase.at - (await shownSeconds(readout))) * 1000);

    await expectColor(card, phase.color ?? phase.name);
    await expect(card).toContainText(phase.text);
    // Landed just past the threshold, and well before the next one.
    const shown = await shownSeconds(readout);
    expect(shown, `${phase.name} readout`).toBeGreaterThanOrEqual(phase.at);
    expect(shown, `${phase.name} readout`).toBeLessThan(phase.at + 30);

    await attach(testInfo, `${prefix}-${phase.name}`, card);
  }
}

test('the Timer Only card turns green, yellow, red at the Standard Speech thresholds', async ({ page }, testInfo) => {
  await openLiveTab(page);

  const readout = page.getByTestId('timer-display');
  // The card is the readout's tile: the status colour is painted on it.
  const card = readout.locator('..');

  // Idle: blue, 00:00, waiting for green.
  await expectColor(card, 'blue');
  await expect(readout).toHaveText('00:00');
  await expect(card).toContainText('Blue phase (ends at 05:00)');
  await attach(testInfo, 'card-blue-idle', card);

  await page.getByPlaceholder('Type speaker name...').fill('Threshold Speaker');
  await page.getByRole('button', { name: /START/i }).click();
  // Running, still under the green threshold: blue. The readout is a moving
  // target, so only that it has left 00:00 is checked.
  await expect(readout).not.toHaveText('00:00');
  await expectColor(card, 'blue');
  expect(await shownSeconds(readout)).toBeLessThan(RULES.green);
  await attach(testInfo, 'card-blue-running', card);

  await walkPhases(page, testInfo, { card, readout, prefix: 'card' });

  // Past red plus the grace: the report marks the speech over time.
  await page.getByRole('button', { name: /FINISH/i }).click();
  await page.getByRole('button', { name: /REPORT/i }).click();
  const row = page.getByRole('row').filter({ hasText: 'Threshold Speaker' });
  await expect(row).toContainText('Yes');
  await expect(row).toContainText('(Disqualified)');
});

test('the Full-Screen Timer stage turns green, yellow, red at the Standard Speech thresholds', async ({ page }, testInfo) => {
  await openLiveTab(page);

  await page.getByRole('button', { name: /^Display mode:/ }).click();
  await page.getByRole('menuitemradio', { name: /Full-Screen Timer/ }).click();
  const stage = page.getByTestId('timer-stage');
  await expect(stage).toBeVisible();
  const readout = stage.getByText(/^\d{2}:\d{2}$/);

  // Idle: blue, 00:00.
  await expectColor(stage, 'blue');
  await expect(readout).toHaveText('00:00');
  await expect(stage).toContainText('Blue phase (ends at 05:00)');
  await attach(testInfo, 'stage-blue-idle', stage);

  await stage.getByRole('button', { name: 'START' }).click();
  await expect(readout).not.toHaveText('00:00');
  await expectColor(stage, 'blue');
  expect(await shownSeconds(readout)).toBeLessThan(RULES.green);
  await attach(testInfo, 'stage-blue-running', stage);

  await walkPhases(page, testInfo, { card: stage, readout, prefix: 'stage' });
});
