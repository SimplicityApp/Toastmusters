import { test, expect } from '@playwright/test';
import { handleEmailUpdates, readEmailUpdates } from '../worker/email-updates.js';
import { mintSessionToken } from '../worker/session-token.js';

// "Email me about new features": the switch in the footer's Feedback menu
// (components/EmailUpdatesSwitch.jsx), on until it is turned off, and its "Learn
// more". The panel talks to the Worker's own code here (worker/email-updates.js)
// over an in-memory store, so what a press records is what a campaign reads.

const UID = 'e2e-email';
const KEY = 'e2e-signing-key';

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

async function open(page, worker, { look = 'classic', width = 400, speeches = 0 } = {}) {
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
  await page.addInitScript(([chosen, finished]) => {
    if (sessionStorage.getItem('e2e_seeded')) return;
    sessionStorage.setItem('e2e_seeded', '1');
    if (chosen === 'new') localStorage.setItem('toastmaster_new_look_choice', 'new');
    // The club question is answered, so nothing else is due.
    localStorage.setItem(
      'toastmaster_prompts',
      JSON.stringify({ speechesFinished: finished, prompts: { club: { asks: 1, lastAskAt: 1, lastAskAtSpeeches: 0, resolution: 'answered' } } })
    );
  }, [look, speeches]);
  await page.setViewportSize({ width, height: 860 });
  await page.goto('/zoom/');
}

const feedback = (page) => page.locator('footer').getByRole('button', { name: /feedback/i });
const theSwitch = (page) => page.getByRole('menuitemcheckbox', { name: 'Email me about new features' });
const details = (page) => page.getByRole('dialog', { name: 'Email me about new features?' });

test.beforeEach(async ({ page }) => {
  await page.clock.install();
});

const OFF = JSON.stringify({ optedOutAt: 1 });

for (const look of ['classic', 'new']) {
  test(`${look} look: on by default with a stored yes; turning it off is kept, and a change of mind counts`, async ({ page }) => {
    const worker = memoryWorker();
    await open(page, worker, { look });
    await feedback(page).click();
    await expect(theSwitch(page)).toHaveAttribute('aria-checked', 'true');
    await expect(theSwitch(page)).toHaveAccessibleDescription('On unless you turn it off.');
    // The default yes is stored under its own wording, so it can be told from a pressed one.
    expect(worker.stored('optin')).toMatchObject({ optedInAt: expect.any(Number), wording: '2026-12-default', default: true });
    expect(worker.stored('optout')).toBeNull();

    await theSwitch(page).click();
    await expect(page.getByText("OK, we won't email you about the app.")).toBeVisible();
    await expect(theSwitch(page)).toHaveAttribute('aria-checked', 'false');
    expect(worker.stored('optout')).toMatchObject({ optedOutAt: expect.any(Number) });

    // Off stays off after a reload: the default never turns it back on.
    await page.reload();
    await feedback(page).click();
    await expect(theSwitch(page)).toHaveAttribute('aria-checked', 'false');

    // A change of mind counts: an opt-out left behind would block every email.
    await theSwitch(page).click();
    await expect(theSwitch(page)).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => worker.stored('optout')).toBeNull();
    expect(worker.stored('optin')).toMatchObject({ wording: '2026-12-default' });
  });

  test(`${look} look: Learn more says it in full, closes without a change, and can stop the emails`, async ({ page }) => {
    const worker = memoryWorker();
    await open(page, worker, { look });
    await feedback(page).click();
    await page.getByRole('menuitem', { name: 'Learn more' }).click();
    const on = page.getByRole('dialog', { name: 'Emails about new features are on' });
    await expect(on).toContainText('1 Main St, Townsville');
    await on.getByRole('button', { name: 'Keep them' }).click();
    await expect(on).toHaveCount(0);
    expect(worker.stored('optout')).toBeNull();

    await feedback(page).click();
    await page.getByRole('menuitem', { name: 'Learn more' }).click();
    await on.getByRole('button', { name: 'Stop the emails' }).click();
    await expect(page.getByText("OK, we won't email you about the app.")).toBeVisible();
    expect(worker.stored('optout')).toMatchObject({ optedOutAt: expect.any(Number) });
  });
}

test('someone who turned it off is shown it off, and can say yes in Learn more', async ({ page }) => {
  const worker = memoryWorker();
  worker.store.set(`optout:zoom:${UID}`, OFF);
  await open(page, worker);
  await feedback(page).click();
  await expect(theSwitch(page)).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('menuitem', { name: 'Learn more' }).click();
  await details(page).getByRole('button', { name: 'Yes, email me' }).click();
  await expect(page.getByText(/^Thank you! We'll email you/)).toBeVisible();
  expect(worker.stored('optin')).toMatchObject({ wording: '2026-12-default' });
  await expect.poll(() => worker.stored('optout')).toBeNull();
});

test('nothing is offered while we have no address for the account', async ({ page }) => {
  const worker = memoryWorker({ contact: null });
  await open(page, worker, { speeches: 5 });
  await feedback(page).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Send feedback', 'Rate the app']);
  await expect(theSwitch(page)).toHaveCount(0);
  expect(worker.stored('optin')).toBeNull();
});

test('someone who turned it on can turn it off after the mailing address is taken away', async ({ page }) => {
  const worker = memoryWorker({ postalAddress: '' });
  worker.store.set(`optin:zoom:${UID}`, JSON.stringify({ optedInAt: 1, wording: '2026-12' }));
  await open(page, worker);
  await feedback(page).click();
  await expect(theSwitch(page)).toHaveAttribute('aria-checked', 'true');
  await theSwitch(page).click();
  await expect(page.getByText("OK, we won't email you about the app.")).toBeVisible();
  expect(worker.stored('optout')).toMatchObject({ optedOutAt: expect.any(Number) });
  await expect(theSwitch(page)).toHaveCount(0);
});

test('at 360px the menu and Learn more fit the panel', async ({ page }) => {
  await open(page, memoryWorker(), { width: 360 });
  await feedback(page).click();
  const menu = await page.getByRole('menu', { name: 'Feedback' }).boundingBox();
  expect(menu.x).toBeGreaterThanOrEqual(0);
  expect(menu.x + menu.width).toBeLessThanOrEqual(360);

  await page.getByRole('menuitem', { name: 'Learn more' }).click();
  const on = page.getByRole('dialog', { name: 'Emails about new features are on' });
  const [dialog, no, yes] = await Promise.all([
    on.boundingBox(),
    on.getByRole('button', { name: 'Stop the emails' }).boundingBox(),
    on.getByRole('button', { name: 'Keep them' }).boundingBox(),
  ]);
  expect(dialog.x).toBeGreaterThanOrEqual(0);
  expect(dialog.x + dialog.width).toBeLessThanOrEqual(360);
  expect(no.y).toBeCloseTo(yes.y, 0);
});
