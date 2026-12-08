import { test, expect } from '@playwright/test';
import { chooseNewLook } from './support/newLook.js';

// What the panel hands zoomSdk.openUrl. The Marketplace Domain Allow List
// matches a host exactly: it names toastmusters.com, not www.toastmusters.com,
// and in production every www link stopped at Zoom's "Accessing Untrusted Web
// Site" page (2026-12-07). So a www.toastmusters.com link goes out on the apex,
// which the Worker 301s back to www; every other host goes out as it is.
// Whether Zoom then lets it through is the real client's part
// (e2e/zoom-client/new-look.md NL-11, NL-23).

/**
 * A module served in place of the pre-bundled @zoom/appssdk. Every method the
 * app asks for exists and resolves; openUrl records the URL it was given.
 */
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

async function openPanel(page) {
  await page.setViewportSize({ width: 400, height: 860 });
  await chooseNewLook(page);
  await page.route('**/.vite/deps/@zoom_appssdk.js*', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: FAKE_SDK })
  );
  await page.route('**/api/zoom/session', (route) =>
    route.fulfill({
      json: {
        identified: true,
        uid: 'e2e-external-links',
        entitlement: { plan: 'free' },
        flags: { new_look: true, pro: true, sounds: true },
        contactKnown: true,
      },
    })
  );
  await page.goto('/zoom/');
  await expect(page.getByTestId('timer-card')).toBeVisible();
}

const opened = (page) => page.evaluate(() => window.__e2eOpened || []);

test('Buy me a coffee opens the allow-listed apex, not www.toastmusters.com', async ({ page }) => {
  await openPanel(page);
  await page.locator('footer').getByRole('button', { name: 'Buy me a coffee' }).click();
  await expect.poll(() => opened(page)).toEqual(['https://toastmusters.com/coffee']);
});

test('How-to videos opens the allow-listed apex, not www.toastmusters.com', async ({ page }) => {
  await openPanel(page);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: 'How-to videos' }).click();
  await expect.poll(() => opened(page)).toEqual(['https://toastmusters.com/tutorials']);
});

test('Rate the app opens the Marketplace listing unchanged', async ({ page }) => {
  await openPanel(page);
  await page.locator('footer').getByRole('button', { name: /feedback/i }).click();
  await page.getByRole('menuitem', { name: 'Rate the app' }).click();
  await expect.poll(() => opened(page)).toEqual(['https://marketplace.zoom.us/apps/sWHvcm4YShyr6SXQQI8DFw']);
});
