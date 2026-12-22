import { test, expect } from '@playwright/test';

// Web sign-in is never behind a release flag (owner, 2026-12-20). On launch
// day "Manage your club" from the Zoom app opened /club/admin in a browser
// with no session: the `pro` flag was asked about an anonymous visitor (0%
// before the rollout), and FlagGate showed "Page not found" with no way to sign
// in and be let in. Now a signed-out visitor on a page whose flag is off is
// asked to sign in and comes back to the same page; a signed-in visitor the
// flag is off for still gets "Page not found". The Worker side (the start and
// the callback answer with pro off) is worker/flags.test.js and
// worker/routing.test.js.

/** /api/me for a browser with no session, the flags answered as `flags`. */
async function signedOut(page, flags) {
  await page.route('**/api/me**', (route) =>
    new URL(route.request().url()).searchParams.get('flags') === '1'
      ? route.fulfill({ json: { uid: null, flags } })
      : route.fulfill({ status: 401, json: { error: 'Unauthorized' } })
  );
  const roster = [];
  await page.route('**/api/club/roster', (route) => {
    roster.push(route.request().url());
    return route.fulfill({ status: 401, json: { error: 'Unauthorized' } });
  });
  return roster;
}

async function returnToOf(link) {
  const url = new URL(await link.getAttribute('href'), 'http://localhost');
  expect(url.pathname).toBe('/api/auth/zoom/start');
  return url.searchParams.get('returnTo');
}

test('signed out with pro off, /club/admin offers Sign in with Zoom back to /club/admin', async ({ page }) => {
  const roster = await signedOut(page, { pro: false });
  await page.goto('/club/admin');

  const view = page.getByTestId('sign-in-to-open');
  await expect(view).toBeVisible();
  await expect(view).toContainText('Sign in to open this page');
  await expect(page.getByText('Page not found')).toHaveCount(0);
  expect(await returnToOf(view.getByRole('link', { name: 'Sign in with Zoom' }))).toBe('/club/admin');
  // The console itself never mounted: it asked for no roster.
  expect(roster).toEqual([]);
});

test('signed in with pro off, /club/admin is still Page not found', async ({ page }) => {
  await page.route('**/api/me**', (route) =>
    route.fulfill({ json: { uid: 'e2e-signed-in', entitlement: { plan: 'free', entitled: false }, flags: { pro: false } } })
  );
  await page.goto('/club/admin');

  await expect(page.getByTestId('not-found')).toContainText('Page not found');
  await expect(page.getByTestId('sign-in-to-open')).toHaveCount(0);
});

test('signed out with pro off, /account and the header offer Sign in with Zoom', async ({ page }) => {
  await signedOut(page, { pro: false });
  await page.goto('/account');

  const card = page.getByTestId('account-sign-in');
  await expect(card).toBeVisible();
  expect(await returnToOf(card.getByRole('link', { name: 'Sign in with Zoom' }))).toBe('/account');
  // Plans and prices stay behind pro.
  await expect(page.getByTestId('account-plan')).toHaveCount(0);

  await page.goto('/');
  await expect(page.getByTestId('sign-in-with-zoom').first()).toBeVisible();
});
