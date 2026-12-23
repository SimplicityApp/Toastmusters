import { test, expect } from '@playwright/test';
import { elapse } from './support/clock.js';
import { handleEmailUpdates, readEmailUpdates } from '../worker/email-updates.js';
import { mintSessionToken } from '../worker/session-token.js';

// "Email me about new features?" (components/EmailUpdatesModal.jsx), asked after
// the third speech and kept in the footer's Feedback menu. The panel talks to
// the Worker's own code here (worker/email-updates.js) over an in-memory store,
// so what a click records is what a campaign would later read.

const UID = 'e2e-email';
const KEY = 'e2e-signing-key';

// A computer two speeches in, with the club question already answered.
const TWO_SPEECHES_IN = JSON.stringify({
  speechesFinished: 2,
  prompts: { club: { asks: 1, lastAskAt: 1, lastAskAtSpeeches: 0, resolution: 'answered' } },
});

function memoryWorker({ contact = { email: 'timer@example.com', updatedAt: 1 }, postalAddress = '1 Main St, Townsville' } = {}) {
  const store = new Map(contact ? [[`contact:zoom:${UID}`, JSON.stringify(contact)]] : []);
  return {
    store,
    stored: (prefix) => JSON.parse(store.get(`${prefix}:zoom:${UID}`) ?? 'null'),
    SESSION_SIGNING_KEY: KEY,
    ANNOUNCE_POSTAL_ADDRESS: postalAddress,
    PROFILES: {
      get: async (key, type) => (type === 'json' ? JSON.parse(store.get(key) ?? 'null') : (store.get(key) ?? null)),
      put: async (key, value) => void store.set(key, value),
      delete: async (key) => void store.delete(key),
    },
  };
}

async function open(page, worker, { look = 'classic', width = 400 } = {}) {
  await page.route('**/api/zoom/session', async (route) =>
    route.fulfill({
      json: {
        identified: true,
        uid: UID,
        token: mintSessionToken(UID, KEY),
        entitlement: { plan: 'free' },
        flags: { pro: false, new_look: look === 'new' },
        contactKnown: true,
        emailUpdates: await readEmailUpdates(worker, UID),
      },
    })
  );
  await page.route('**/api/zoom/email-updates', async (route) => {
    const request = route.request();
    const response = await handleEmailUpdates(
      new Request(request.url(), { method: request.method(), headers: { authorization: request.headers().authorization }, body: request.postData() }),
      worker
    );
    await route.fulfill({ status: response.status, json: await response.json() });
  });
  await page.addInitScript(([chosen, prompts]) => {
    if (sessionStorage.getItem('e2e_seeded')) return;
    sessionStorage.setItem('e2e_seeded', '1');
    if (chosen === 'new') localStorage.setItem('toastmaster_new_look_choice', 'new');
    localStorage.setItem('toastmaster_prompts', prompts);
  }, [look, TWO_SPEECHES_IN]);
  await page.setViewportSize({ width, height: 860 });
  await page.goto('/zoom/');
}

const question = (page) => page.getByRole('dialog', { name: 'Email me about new features?' });

async function timeOneSpeech(page, look = 'classic') {
  if (look === 'new') {
    await page.getByRole('button', { name: /^(Who's speaking\?|Speaker:)/ }).click();
    await page.getByRole('textbox', { name: 'Type a name, or pick one' }).fill('Priya');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Start' }).click();
    await elapse(page, 1500);
    await page.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('button', { name: 'Finish' }).click();
    return;
  }
  await page.getByRole('button', { name: /START/i }).click();
  await elapse(page, 1200);
  await page.getByRole('button', { name: /FINISH/i }).click();
}

async function openFromMenu(page, label) {
  await page.locator('footer').getByRole('button', { name: /feedback/i }).click();
  await page.getByRole('menuitem', { name: label }).click();
}

test.beforeEach(async ({ page }) => {
  await page.clock.install();
});

for (const look of ['classic', 'new']) {
  test(`${look} look: asked after the third speech; a yes is kept with its date, and can be taken back`, async ({ page }) => {
    const worker = memoryWorker();
    await open(page, worker, { look });
    await timeOneSpeech(page, look);
    // Not on the Finish click itself.
    await expect(question(page)).toHaveCount(0);
    await elapse(page, 3000);
    await expect(question(page)).toBeVisible();
    await expect(question(page)).toContainText('1 Main St, Townsville');
    // Nothing is recorded by showing it.
    expect([...worker.store.keys()]).toEqual([`contact:zoom:${UID}`]);

    await question(page).getByRole('button', { name: 'Yes, email me' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Thank you' })).toBeVisible();
    expect(worker.stored('optin')).toMatchObject({ optedInAt: expect.any(Number), wording: '2026-12' });
    await elapse(page, 2000);
    await expect(question(page)).toHaveCount(0);

    // After a reload the menu says so, and stops them.
    await page.reload();
    await openFromMenu(page, 'Email updates: on');
    await page.getByRole('dialog', { name: 'Email updates are on' }).getByRole('button', { name: 'Stop the emails' }).click();
    await expect(page.getByRole('status').filter({ hasText: "we won't email you" })).toBeVisible();
    expect(worker.stored('optout')).toMatchObject({ optedOutAt: expect.any(Number) });
  });
}

test('No thanks is kept as an opt-out and never asked again; the menu still offers it', async ({ page }) => {
  const worker = memoryWorker();
  await open(page, worker);
  await timeOneSpeech(page);
  await elapse(page, 3000);
  await question(page).getByRole('button', { name: 'No thanks' }).click();
  await expect(page.getByRole('status').filter({ hasText: "we won't email you" })).toBeVisible();
  expect(worker.stored('optin')).toBeNull();
  expect(worker.stored('optout')).toMatchObject({ optedOutAt: expect.any(Number) });

  // Nor on another computer, which never asked.
  await page.evaluate((prompts) => localStorage.setItem('toastmaster_prompts', prompts), TWO_SPEECHES_IN);
  await page.reload();
  await timeOneSpeech(page);
  await elapse(page, 4000);
  await expect(question(page)).toHaveCount(0);

  await openFromMenu(page, 'Email updates: off');
  await question(page).getByRole('button', { name: 'Yes, email me' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Thank you' })).toBeVisible();
  expect(worker.stored('optout')).toBeNull();
  expect(worker.stored('optin')).toMatchObject({ wording: '2026-12' });
});

for (const [why, options] of [
  ['we have no address for the account', { contact: null }],
  ['the mailing address is not set', { postalAddress: '' }],
]) {
  test(`nothing is asked or offered while ${why}`, async ({ page }) => {
    await open(page, memoryWorker(options));
    await timeOneSpeech(page);
    await elapse(page, 4000);
    await expect(question(page)).toHaveCount(0);
    await page.locator('footer').getByRole('button', { name: /feedback/i }).click();
    await expect(page.getByRole('menuitem', { name: 'Send feedback' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /Email updates/ })).toHaveCount(0);
  });
}

test('at 360px the whole question fits, with both answers side by side', async ({ page }) => {
  await open(page, memoryWorker(), { width: 360 });
  await openFromMenu(page, 'Email updates: off');
  const [dialog, no, yes] = await Promise.all([
    question(page).boundingBox(),
    question(page).getByRole('button', { name: 'No thanks' }).boundingBox(),
    question(page).getByRole('button', { name: 'Yes, email me' }).boundingBox(),
  ]);
  expect(dialog.x).toBeGreaterThanOrEqual(0);
  expect(dialog.x + dialog.width).toBeLessThanOrEqual(360);
  expect(no.y).toBeCloseTo(yes.y, 0);
});
