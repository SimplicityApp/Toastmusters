import { test, expect } from '@playwright/test';

// A sign-in that comes back from Zoom after its state expired (worker/auth.js).
// In production on 2026-12-20 the owner started Sign in with Zoom from
// /club/admin, left Zoom's consent screen open, and clicked Allow five hours
// later: the callback fell through to the install page, signed out, with
// nothing said. The Worker now sends it back to the page it was for with
// `?signin=failed&reason=expired` (worker/auth.test.js); that page must say the
// sign-in timed out and offer Sign in with Zoom back to the same page.

const MESSAGE = 'Your sign-in timed out';

async function signedOut(page, flags) {
  await page.route('**/api/me**', (route) =>
    new URL(route.request().url()).searchParams.get('flags') === '1'
      ? route.fulfill({ json: { uid: null, flags } })
      : route.fulfill({ status: 401, json: { error: 'Unauthorized' } })
  );
  await page.route('**/api/club/roster', (route) => route.fulfill({ status: 401, json: { error: 'Unauthorized' } }));
  await page.route('**/api/club', (route) => route.fulfill({ status: 401, json: { error: 'sign_in_required' } }));
}

/** The returnTo a "Sign in with Zoom" link carries, decoded. */
async function returnToOf(link) {
  const url = new URL(await link.getAttribute('href'), 'http://localhost');
  expect(url.pathname).toBe('/api/auth/zoom/start');
  return url.searchParams.get('returnTo');
}

test('a timed-out sign-in on /club/admin says so and offers Sign in with Zoom back to the console', async ({ page }) => {
  await signedOut(page, { pro: true });
  await page.goto('/club/admin?signin=failed&reason=expired');

  const notice = page.getByRole('alert').filter({ hasText: MESSAGE });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('Sign in with Zoom to try again');
  const signIn = notice.getByTestId('signin-retry');
  await expect(signIn).toHaveText('Sign in with Zoom');
  // Back to the console, without the failure params.
  expect(await returnToOf(signIn)).toBe('/club/admin');
  // Not the install page.
  await expect(page.getByText(/installed successfully/i)).toHaveCount(0);
});

test('a timed-out sign-in on /club/admin with pro off still says so, over the sign-in view', async ({ page }) => {
  await signedOut(page, { pro: false });
  await page.goto('/club/admin?signin=failed&reason=expired');

  await expect(page.getByRole('alert').filter({ hasText: MESSAGE })).toBeVisible();
  await expect(page.getByTestId('sign-in-to-open')).toBeVisible();
  expect(await returnToOf(page.getByTestId('signin-retry'))).toBe('/club/admin');
});

test('a timed-out sign-in on /account says so in the page, once, and offers Sign in with Zoom', async ({ page }) => {
  await signedOut(page, { pro: true });
  await page.goto('/account?signin=failed&reason=expired');

  await expect(page.getByText(MESSAGE)).toHaveCount(1);
  const signIn = page.getByTestId('signin-retry');
  await expect(signIn).toHaveCount(1);
  await expect(signIn).toHaveText('Sign in with Zoom');
  expect(await returnToOf(signIn)).toBe('/account');
});
