import { test, expect } from '@playwright/test';
import { captureAnalytics, clicks, controls } from './support/click-capture.js';
import { chooseNewLook } from './support/newLook.js';

// #255: what posthog-js really sends for a click in the Zoom app, both looks.
// The control's name is in it; a speaker's name is not, whether it is the text
// of the clicked element, its aria-label or what was typed in the field.

const SEED = [
  { id: 'a', name: 'Zelda Quill', role: 'Standard Speech', rules: { green: 300, yellow: 360, red: 420, graceAfterRed: 30 }, completed: false },
  { id: 'b', name: 'Orson Vane', role: 'Ice Breaker', rules: { green: 240, yellow: 300, red: 360, graceAfterRed: 30 }, completed: false },
];
const NAMES = /Zelda|Quill|Orson|Vane|Typed|Person/;

async function open(page, newLook) {
  if (newLook) await chooseNewLook(page);
  await page.route('**/api/zoom/session', (route) =>
    route.fulfill({
      json: {
        identified: true, uid: 'e2e-clicks', entitlement: { plan: 'free' },
        flags: { new_look: newLook, pro: false, sounds: true },
      },
    })
  );
  await page.addInitScript((agenda) => localStorage.setItem('toastmaster_agenda', agenda), JSON.stringify(SEED));
  await page.goto('/zoom/');
}

/** One label inside another would hide the inner one: posthog-js keeps the outermost. */
const nestedLabels = (page) =>
  page.locator('[data-ph-capture-attribute-control] [data-ph-capture-attribute-control]').count();

test('old look: a rage click names its control and carries no speaker name', async ({ page }) => {
  const events = await captureAnalytics(page);
  await open(page, false);
  await expect(page.getByRole('button', { name: 'START' })).toBeVisible();
  expect(await nestedLabels(page)).toBe(0);
  await page.getByRole('button', { name: 'AGENDA', exact: true }).click();
  expect(await nestedLabels(page)).toBe(0);
  await page.getByText('Zelda Quill', { exact: true }).click();
  await page.getByRole('button', { name: 'AGENDA', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Orson Vane' }).click();
  await page.getByPlaceholder('Enter speaker name').fill('Typed Person');
  await page.getByPlaceholder('Enter speaker name').click({ clickCount: 3 });

  await expect.poll(() => controls(events, '$rageclick'), { timeout: 15_000 }).toEqual(['agenda-form-name']);
  expect(controls(events, '$autocapture')).toEqual(
    expect.arrayContaining(['tab-agenda', 'agenda-load-speaker', 'agenda-edit', 'agenda-form-name'])
  );
  expect(JSON.stringify(clicks(events))).not.toMatch(NAMES);
});

test('new look: the same controls have the same names', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  const events = await captureAnalytics(page);
  await open(page, true);
  await expect(page.getByTestId('timer-card')).toBeVisible();
  expect(await nestedLabels(page)).toBe(0);
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Agenda' }).click();
  expect(await nestedLabels(page)).toBe(0);
  await page.getByRole('button', { name: 'Edit Orson Vane' }).click({ clickCount: 3 });

  await expect.poll(() => controls(events, '$autocapture'), { timeout: 15_000 }).toEqual(
    expect.arrayContaining(['tab-agenda', 'agenda-edit'])
  );
  expect(JSON.stringify(clicks(events))).not.toMatch(NAMES);
});
