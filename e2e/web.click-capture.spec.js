import { test, expect } from '@playwright/test';
import { captureAnalytics, clicks, controls } from './support/click-capture.js';

// #255 on the web app: a rage click names its control, under the same name as
// in the Zoom app (e2e/zoom.click-capture.spec.js), and no speaker's name is sent.

const SEED = [
  { id: 'a', name: 'Zelda Quill', role: 'Standard Speech', rules: { green: 300, yellow: 360, red: 420, graceAfterRed: 30 }, completed: false },
];

test('a rage click names its control and carries no speaker name', async ({ page }) => {
  const events = await captureAnalytics(page);
  await page.addInitScript((agenda) => localStorage.setItem('toastmaster_agenda', agenda), JSON.stringify(SEED));
  await page.goto('/timer/app');
  await expect(page.getByRole('button', { name: /START/i })).toBeVisible();
  await page.getByRole('button', { name: 'AGENDA', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Zelda Quill' }).click();
  await page.getByPlaceholder('Enter speaker name').fill('Typed Person');
  await page.getByPlaceholder('Enter speaker name').click({ clickCount: 3 });

  await expect.poll(() => controls(events, '$rageclick'), { timeout: 15_000 }).toEqual(['agenda-form-name']);
  expect(controls(events, '$autocapture')).toEqual(expect.arrayContaining(['tab-agenda', 'agenda-edit']));
  expect(JSON.stringify(clicks(events))).not.toMatch(/Zelda|Quill|Typed|Person/);
});
