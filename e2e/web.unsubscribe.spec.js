import { test, expect } from '@playwright/test';
import * as workerModule from '../worker/index.js';
import { makeKv, makeCtx, makeEmptyAssets } from '../worker/durable-object-fake.js';
import { unsubscribeUrl, optOutKey } from '../worker/unsubscribe.js';

// The unsubscribe link in announcement email (docs/EMAIL_ANNOUNCEMENTS.md).
//
// /unsubscribe is Worker-rendered and the dev server cannot serve it, so every
// request to the site goes to the real Worker, in-process, with an in-memory
// PROFILES (the pattern of zoom.meeting-polls.spec.js). The signed link, the
// one-click POST and the uninstall purge are proven in worker/unsubscribe.test.js
// and worker/user-data.test.js; this is the page a person sees.

const ORIGIN = 'https://www.timer-dev.toastmusters.com';
const SECRET = 'e2e-unsubscribe-key';

let env;

test.beforeEach(async ({ page }) => {
  env = { PROFILES: makeKv(), ASSETS: makeEmptyAssets(), UNSUBSCRIBE_SIGNING_KEY: SECRET, ROOT_ORIGIN: ORIGIN };
  const ctx = makeCtx();
  await page.route(`${ORIGIN}/**`, async (route) => {
    const request = route.request();
    const method = request.method();
    const res = await workerModule.default.fetch(
      new Request(request.url(), {
        method,
        headers: { ...request.headers(), host: new URL(ORIGIN).host },
        ...(method === 'GET' || method === 'HEAD' ? {} : { body: request.postDataBuffer() }),
      }),
      env,
      ctx
    );
    await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
  });
});

test('opening the link asks first; the button unsubscribes, and the link then says so', async ({ page }) => {
  const link = unsubscribeUrl(ORIGIN, SECRET, 'e2e-uid');

  await page.goto(link);
  await expect(page.getByRole('heading', { level: 1, name: 'Unsubscribe from Toastmusters Timer emails?' })).toBeVisible();
  // Opening the link is not the opt-out: a mail scanner opens every link.
  expect(env.PROFILES.store.has(optOutKey('e2e-uid'))).toBe(false);

  await page.getByRole('button', { name: 'Unsubscribe' }).click();
  await expect(page.getByRole('heading', { level: 1, name: "You're unsubscribed" })).toBeVisible();
  await expect(page.getByText('The app works exactly as before.', { exact: false })).toBeVisible();
  expect(env.PROFILES.store.has(optOutKey('e2e-uid'))).toBe(true);

  await page.goto(link);
  await expect(page.getByRole('heading', { level: 1, name: "You're unsubscribed" })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Unsubscribe' })).toHaveCount(0);
});

test('a link cut short says it does not work and points to the other ways out', async ({ page }) => {
  const link = unsubscribeUrl(ORIGIN, SECRET, 'e2e-uid').slice(0, -5);

  const response = await page.goto(link);
  expect(response.status()).toBe(400);
  await expect(page.getByRole('heading', { level: 1, name: "This unsubscribe link doesn't work" })).toBeVisible();
  await expect(page.getByRole('link', { name: 'privacy policy' })).toHaveAttribute('href', '/privacy');
  await expect(page.getByRole('button', { name: 'Unsubscribe' })).toHaveCount(0);
});
