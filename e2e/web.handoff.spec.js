import { test, expect } from '@playwright/test';

// Where the Zoom app's one-time sign-in link lands when it no longer works
// (worker/auth-handoff.js): spent, older than a minute, or not ours. The Worker
// sends the browser on to the page it was for, signed out, with
// `?signin=failed&reason=handoff_expired`. That page must say what happened and
// offer "Sign in with Zoom" back to the same page: never a dead end. The
// signed-in landing itself is a Worker redirect and a cookie, unit-tested in
// worker/auth-handoff.test.js.

const FLAGS = { pro: true, sounds: true };

async function signedOut(page) {
  await page.route('**/api/me**', (route) =>
    new URL(route.request().url()).searchParams.get('flags') === '1'
      ? route.fulfill({ json: { uid: null, flags: FLAGS } })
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

test('an expired link to the club console says so and offers Sign in with Zoom back to the console', async ({ page }) => {
  await signedOut(page);
  await page.goto('/club/admin?signin=failed&reason=handoff_expired');

  const notice = page.getByRole('alert').filter({ hasText: 'The sign-in link from the Zoom app has expired' });
  await expect(notice).toBeVisible();
  const signIn = notice.getByRole('link', { name: 'Sign in with Zoom' });
  await expect(signIn).toBeVisible();
  expect(await returnToOf(signIn)).toBe('/club/admin');
  await expect(notice.getByText('Sign in again')).toHaveCount(0);

  // The console's own way in is there too, under the notice.
  await expect(page.getByTestId('sign-in-with-zoom')).toBeVisible();
});

test('an expired link to the account page says so in the page and offers Sign in with Zoom', async ({ page }) => {
  await signedOut(page);
  await page.goto('/account?signin=failed&reason=handoff_expired');

  await expect(page.getByText('The sign-in link from the Zoom app has expired')).toBeVisible();
  const signIn = page.getByTestId('signin-retry');
  await expect(signIn).toHaveText('Sign in with Zoom');
  expect(await returnToOf(signIn)).toBe('/account');
});
