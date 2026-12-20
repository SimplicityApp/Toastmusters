import { test, expect } from '@playwright/test';
import { skipProTour } from './support/proTour.js';

// The Zoom app's links to signed-in web pages (apps/zoom-app/src/utils/webHandoff.js):
// "Manage your club" and "See everything in Pro" ask the Worker for a one-time
// link (POST /api/auth/handoff, worker/auth-handoff.js) and hand that to
// zoomSdk.openUrl, on the allow-listed apex like every www.toastmusters.com
// link; without one they open the plain page, as before. What the Worker does
// with the link is unit-tested (worker/auth-handoff.test.js); that Zoom lets
// it out and the browser lands signed in is the real client's part
// (e2e/zoom-client/web-handoff.md).

const CODE = 'DTSP-7K2QM9';
const CLUB_REF = { id: 'club-1', name: 'Downtown Speakers' };
const TOKEN = 'A'.repeat(43);
const signedInUrl = (to) =>
  `https://www.toastmusters.com/api/auth/handoff?t=${TOKEN}&to=${encodeURIComponent(to)}`;
const onApex = (url) => url.replace('https://www.toastmusters.com', 'https://toastmusters.com');

const CLUB_ENTITLEMENT = {
  plan: 'pro',
  status: 'active',
  entitled: true,
  currentPeriodEnd: Date.now() + 200 * 24 * 60 * 60 * 1000,
  cancelAtPeriodEnd: false,
  source: 'club',
  club: CLUB_REF,
};

/** GET /api/club for the club's admin: its code, invite link and places. */
const ADMIN_CLUB = {
  ver: 1,
  club: CLUB_REF,
  kit: { name: 'Downtown Speakers', logoUrl: null, primaryColor: '#772432', showOnCards: true, showOnReports: true },
  presets: null,
  badge: null,
  cards: null,
  timezone: null,
  role: 'admin',
  isOwner: true,
  code: CODE,
  shareUrl: `https://www.toastmusters.com/pro/${CODE}`,
  placesUsed: 1,
  placesTotal: 3,
  plan: 'pro',
  entitled: true,
  status: 'active',
  currentPeriodEnd: CLUB_ENTITLEMENT.currentPeriodEnd,
  cancelAtPeriodEnd: false,
  source: 'club',
};

/** @zoom/appssdk in the page: every method resolves; openUrl records its URL. */
const FAKE_SDK = `
const opened = (window.__e2eOpened = window.__e2eOpened || []);
const impl = {
  config: async () => ({ runningContext: 'inMeeting', unsupportedApis: [], auth: { status: 'authorized' } }),
  getUserContext: async () => ({ status: 'authorized', role: 'host', screenName: 'E2E Timer' }),
  getAppContext: async () => ({ context: 'e2e-app-context' }),
  getRunningContext: async () => ({ context: 'inMeeting' }),
  getMeetingParticipants: async () => ({ participants: [] }),
  openUrl: async ({ url }) => { opened.push(url); return {}; },
};
const sdk = new Proxy(impl, {
  get(target, prop) {
    if (prop in target) return target[prop];
    if (prop === 'then' || typeof prop !== 'string') return undefined;
    if (prop.startsWith('on') || prop.startsWith('off')) return () => {};
    return async () => ({});
  },
});
export default sdk;
`;

/**
 * Open the classic panel as the club's admin. `handoff` answers
 * POST /api/auth/handoff; every request to it is kept.
 */
async function openPanel(page, { handoff }) {
  const asked = [];
  await skipProTour(page);
  await page.setViewportSize({ width: 400, height: 860 });
  await page.route('**/.vite/deps/@zoom_appssdk.js*', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: FAKE_SDK })
  );
  await page.route('**/api/zoom/session', (route) =>
    route.fulfill({
      json: {
        identified: true,
        isGuest: false,
        uid: 'e2e-club-admin',
        token: 'e2e-session-token',
        entitlement: CLUB_ENTITLEMENT,
        flags: { pro: true, sounds: true, new_look: false },
        contactKnown: true,
      },
    })
  );
  await page.route('**/api/club', (route) => route.fulfill({ json: ADMIN_CLUB }));
  await page.route('**/api/auth/handoff', async (route) => {
    const request = route.request();
    asked.push({
      method: request.method(),
      authorization: request.headers().authorization ?? null,
      body: JSON.parse(request.postData() || '{}'),
    });
    await route.fulfill(handoff(asked.at(-1)));
  });
  await page.goto('/zoom/');
  await expect(page.getByRole('button', { name: /START/i })).toBeVisible();
  await page.getByRole('button', { name: 'Manage your Pro plan' }).click();
  return asked;
}

const opened = (page) => page.evaluate(() => window.__e2eOpened || []);

test('Manage your club opens the console through a one-time signed-in link', async ({ page }) => {
  const asked = await openPanel(page, { handoff: ({ body }) => ({ json: { url: signedInUrl(body.returnTo) } }) });

  await page.getByRole('button', { name: /manage your club/i }).click();
  await expect.poll(() => opened(page)).toEqual([onApex(signedInUrl('/club/admin'))]);
  expect(asked).toEqual([
    { method: 'POST', authorization: 'Bearer e2e-session-token', body: { returnTo: '/club/admin' } },
  ]);
  await expect(page.getByText(/Could not open your browser/)).toHaveCount(0);
});

test('Manage your club opens the plain console when the Worker has no link to give', async ({ page }) => {
  // 404: web sign-in is not released for this account (the pro flag).
  await openPanel(page, { handoff: () => ({ status: 404, json: { error: 'Not found' } }) });

  await page.getByRole('button', { name: /manage your club/i }).click();
  await expect.poll(() => opened(page)).toEqual(['https://toastmusters.com/club/admin']);
});

test('See everything in Pro opens the Pro page signed in', async ({ page }) => {
  const asked = await openPanel(page, { handoff: ({ body }) => ({ json: { url: signedInUrl(body.returnTo) } }) });

  await page.getByRole('button', { name: /See everything in Pro/ }).click();
  await expect.poll(() => opened(page)).toEqual([onApex(signedInUrl('/pro'))]);
  expect(asked.map((a) => a.body)).toEqual([{ returnTo: '/pro' }]);
});
