import { test, expect } from '@playwright/test';
import { elapse } from './support/clock.js';

// The new look's two questions (components/PeriodicPrompts.jsx, the counts in
// packages/shared/promptScheduler.js):
// - "How do you like the new look?" (components/NewLookFeedbackModal.jsx), on
//   design B, 2.5 s after a Finish once the new look was used on two days with
//   three speeches finished in it. Once per device.
// - "What made you switch back?" (components/NewLookRevertModal.jsx), on
//   today's panel, after the device's second switch back. Once per device.
// Plain browser, Zoom SDK absent; the PostHog events are unit-tested.

const FLAGS = { new_look: true, pro: false, sounds: true };

// The 2.5 s hold, the speech's second and the Thank-you's close run on the
// page's clock (support/clock.js).
test.beforeEach(async ({ page }) => {
  await page.clock.install();
});

function session(page) {
  return page.route('**/api/zoom/session', (route) =>
    route.fulfill({ json: { identified: true, uid: 'e2e-new-look-feedback', entitlement: { plan: 'free' }, flags: FLAGS } })
  );
}

/** A device on design B that used it on an earlier day for two speeches, set once. */
function seedNewLookUse(page) {
  return page.addInitScript(() => {
    if (sessionStorage.getItem('e2e_seeded')) return;
    sessionStorage.setItem('e2e_seeded', '1');
    localStorage.setItem('toastmaster_new_look_choice', 'new');
    localStorage.setItem('toastmaster_prompts', JSON.stringify({ speechesFinished: 2 }));
    // This device's own count, never synced (packages/shared/promptScheduler.js).
    localStorage.setItem(
      'toastmaster_new_look_prompts',
      JSON.stringify({ newLook: { days: ['2026-11-30'], speeches: 2, reverts: 0 } })
    );
  });
}

async function timeOneSpeech(page, name) {
  await page.getByRole('button', { name: /^(Who's speaking\?|Speaker:)/ }).click();
  await page.getByRole('textbox', { name: 'Type a name, or pick one' }).fill(name);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Start' }).click();
  await elapse(page, 1500);
  await expect(page.getByTestId('timer-display')).not.toHaveText('00:00');
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByRole('button', { name: 'Start' })).toBeVisible();
}

const rating = (page) => page.getByRole('dialog', { name: 'How do you like the new look?' });
const why = (page) => page.getByRole('dialog', { name: 'What made you switch back?' });
const classicTabs = (page) => page.getByRole('navigation', { name: 'Tabs' });

test('after the third speech on a second day, design B asks how the new look is going, once', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  await seedNewLookUse(page);
  await session(page);
  await page.goto('/zoom/');
  await expect(page.getByTestId('timer-card')).toBeVisible();

  await timeOneSpeech(page, 'Priya');
  // Held back a moment, so it never lands on the Finish click.
  await expect(rating(page)).toHaveCount(0);
  await elapse(page, 3000);
  await expect(rating(page)).toBeVisible();
  await expect(rating(page)).toContainText('Not for me');
  await expect(rating(page).getByRole('button', { name: 'Send' })).toBeDisabled();

  await rating(page).getByRole('radio', { name: '4 of 5' }).click();
  await rating(page).getByRole('textbox', { name: /What would you change\?/ }).fill('Bigger Start button');
  await rating(page).getByRole('button', { name: 'Send' }).click();
  await expect(rating(page).getByRole('status')).toContainText('Thank you');
  await elapse(page, 4000);
  await expect(rating(page)).toHaveCount(0);

  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_new_look_prompts')));
  expect(stored.newLook.speeches).toBe(3);
  expect(stored.newLook.days).toHaveLength(2);
  expect(stored.prompts.new_look).toMatchObject({ asks: 1, resolution: 'answered' });
  // None of it in the prompt state a Pro account syncs to its other devices.
  const synced = await page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_prompts')));
  expect(synced.speechesFinished).toBe(3);
  expect(synced.newLook).toBeUndefined();
  expect(synced.prompts.new_look).toBeUndefined();

  // Never again on this device.
  await page.reload();
  await expect(page.getByTestId('timer-card')).toBeVisible();
  await timeOneSpeech(page, 'Sam');
  await elapse(page, 4000);
  await expect(rating(page)).toHaveCount(0);
});

test('the second switch back from the new look asks why, once; the first does not', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  await page.addInitScript(() => {
    if (!localStorage.getItem('toastmaster_new_look_choice')) localStorage.setItem('toastmaster_new_look_choice', 'new');
  });
  await session(page);
  await page.goto('/zoom/');
  await expect(page.getByTestId('timer-card')).toBeVisible();

  const backToOld = async () => {
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Back to the old look' }).click();
    await expect(classicTabs(page)).toBeVisible();
  };

  await backToOld();
  await elapse(page, 4000);
  await expect(why(page)).toHaveCount(0);

  await page.getByRole('button', { name: 'Use the new look' }).click();
  await expect(page.getByTestId('timer-card')).toBeVisible();
  await backToOld();
  await elapse(page, 3000);
  await expect(why(page)).toBeVisible();
  await why(page).getByRole('textbox', { name: 'What made you switch back?' }).fill('I missed the display menu');
  await why(page).getByRole('button', { name: 'Send' }).click();
  await expect(why(page).getByRole('status')).toContainText('Thank you');
  await elapse(page, 4000);
  await expect(why(page)).toHaveCount(0);

  // A third switch back asks nothing.
  await page.getByRole('button', { name: 'Use the new look' }).click();
  await expect(page.getByTestId('timer-card')).toBeVisible();
  await backToOld();
  await elapse(page, 4000);
  await expect(why(page)).toHaveCount(0);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_new_look_prompts')));
  expect(stored.newLook.reverts).toBe(3);
  expect(stored.prompts.new_look_revert).toMatchObject({ asks: 1, resolution: 'answered' });
});
