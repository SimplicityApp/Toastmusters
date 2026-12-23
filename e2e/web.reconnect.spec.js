import { test, expect } from '@playwright/test';

// The re-auth landing (GitHub issue #96) in a plain browser.
//
// This runs on the Vite dev server, with no Worker in front of it, so neither
// of the Worker's redirects happens here: /oauth/redirect?code=… (a 302 to
// ?welcome=back|new that sets tt_approved) and a marked browser's bare /
// (a 302 to /reconnect) are proven in worker/routing.test.js and
// worker/reconnect.test.js. These tests open the URLs the Worker redirects to
// and check the page each one shows, plus the reconnect page and the links
// between it and the homepage.

// The build's install screen, or the Marketplace listing when it has none.
const INSTALL_HREF = /^https:\/\/(zoom\.us\/oauth\/authorize\?|marketplace\.zoom\.us\/apps\/)/;
const DEEPLINK_HREF = /^https:\/\/marketplace\.zoom\.us\/zoomapp\/[^/]+\/context\/meeting\/target\/launch\/deeplink$/;

test.describe('reconnect page', () => {
  test('/reconnect explains why Zoom sent the user here and offers "Approve in Zoom"', async ({ page }) => {
    await page.goto('/reconnect');

    await expect(page.getByRole('heading', { level: 1, name: 'Reconnect Toastmusters Timer to Zoom' })).toBeVisible();
    await expect(page.getByText("If Zoom asked you to approve the app again, you're in the right place.", { exact: false })).toBeVisible();
    await expect(page.getByText('Your agendas, roles and reports are safe.')).toBeVisible();
    await expect(page.getByText('Why am I seeing this?', { exact: false })).toBeVisible();

    // Same tab: Zoom's approval screen comes back to "You're reconnected".
    const approve = page.getByRole('link', { name: 'Approve in Zoom' });
    await expect(approve).toBeVisible();
    await expect(approve).toHaveAttribute('href', INSTALL_HREF);
    await expect(approve).not.toHaveAttribute('target');

    await expect(page.getByRole('link', { name: 'Use the browser timer instead' })).toHaveAttribute('href', '/timer/app');
    await expect(page.getByRole('link', { name: 'Already approved? Open in Zoom' })).toHaveAttribute('href', DEEPLINK_HREF);

    // The homepage's static skeleton is cleared on every path but /, so it
    // never shows under the reconnect page.
    await expect(page.locator('.static-landing')).toHaveCount(0);
  });

  // Three ways home, all a full page load to /?home. Behind the Worker, that
  // request also stops a marked browser's bare / from coming back here
  // (worker/reconnect.js, proven in the Worker tests: no Worker runs here).
  test('the header offers the homepage too: its "Homepage" link and the logo', async ({ page }) => {
    await page.goto('/reconnect');

    const banner = page.getByRole('banner');
    await expect(banner.getByRole('link', { name: 'Homepage' })).toBeVisible();
    await expect(banner.getByRole('link', { name: 'Homepage' })).toHaveAttribute('href', '/?home');
    await expect(banner.getByRole('link', { name: /^Toastmusters Timer app logo/ })).toHaveAttribute('href', '/?home');

    await banner.getByRole('link', { name: 'Homepage' }).click();
    await expect(page).toHaveURL(/\/\?home$/);
    await expect(page.getByRole('heading', { level: 1, name: /Toastmusters Timer – Free Toastmasters Speech Timer/ })).toBeVisible();
  });

  test('"Go to the homepage" goes to /?home and shows the homepage, also after a reload', async ({ page }) => {
    await page.goto('/reconnect');

    await page.getByRole('link', { name: 'Go to the homepage' }).click();

    await expect(page).toHaveURL(/\/\?home$/);
    await expect(page.getByRole('heading', { level: 1, name: /Toastmusters Timer – Free Toastmasters Speech Timer/ })).toBeVisible();

    await page.reload();
    await expect(page).toHaveURL(/\/\?home$/);
    await expect(page.getByRole('link', { name: 'Reconnect it' })).toBeVisible();
  });

  test('the homepage\'s "Already use the Zoom app? Reconnect it" opens the reconnect page', async ({ page }) => {
    await page.goto('/');

    const reconnect = page.getByRole('link', { name: 'Reconnect it' });
    await expect(reconnect).toBeVisible();
    await reconnect.click();

    // The source names the door for the page's analytics (#246).
    await expect(page).toHaveURL(/\/reconnect\?source=homepage_link$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Reconnect Toastmusters Timer to Zoom' })).toBeVisible();
  });

  // The December 2026 campaign (packages/shared/reconnectCampaign.js) runs from
  // 2026-12-20 until 2027-04-19; outside it the hero opens as before.
  for (const width of [1280, 904, 768, 375]) {
    test(`the homepage points returning users at "Add to Zoom" while the campaign runs, at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.clock.setFixedTime(Date.UTC(2027, 0, 10));
      await page.goto('/');

      const note = page.getByRole('link', { name: 'Already use Toastmusters Timer in Zoom? Click here' });
      await expect(note).toBeVisible();
      const button = page.getByRole('main').getByRole('link', { name: 'Add to Zoom', exact: true }).first();
      expect(await note.getAttribute('href')).toBe(await button.getAttribute('href'));

      // Beside or above the button, on the screen, and over nothing that is read or clicked.
      const box = await note.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const others = [button, page.getByRole('main').getByRole('link', { name: 'Use in Browser →' }).first(), page.getByText('An independent app, not affiliated')];
      for (const other of others) {
        // The words, not their block: a centred line's block is as wide as the page.
        const there = await other.evaluate((el) => {
          if (el.tagName === 'A') return el.getBoundingClientRect().toJSON();
          const words = document.createRange();
          words.selectNodeContents(el);
          return words.getBoundingClientRect().toJSON();
        });
        const apart = box.x + box.width <= there.x || there.x + there.width <= box.x || box.y + box.height <= there.y || there.y + there.height <= box.y;
        expect(apart, await other.innerText()).toBe(true);
      }
    });
  }

  test('the homepage shows no such note once the campaign is over', async ({ page }) => {
    await page.clock.setFixedTime(Date.UTC(2027, 4, 1));
    await page.goto('/');

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('link', { name: /Already use Toastmusters Timer in Zoom/ })).toHaveCount(0);
  });

  // Where the Worker sends a marked browser's bare / (worker/reconnect.js).
  test('/reconnect?source=marked_root is the same reconnect page', async ({ page }) => {
    await page.goto('/reconnect?source=marked_root');

    await expect(page.getByRole('heading', { level: 1, name: 'Reconnect Toastmusters Timer to Zoom' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Approve in Zoom' })).toBeVisible();
  });
});

test.describe('install landing', () => {
  test('?welcome=back shows "You\'re reconnected" with a way back into Zoom', async ({ page }) => {
    await page.goto('/oauth/redirect?welcome=back');

    await expect(page.getByRole('heading', { name: "You're reconnected" })).toBeVisible();
    await expect(page.getByText('Your agendas, roles and reports are exactly where you left them.')).toBeVisible();

    const openInZoom = page.getByRole('link', { name: 'Open in Zoom' });
    await expect(openInZoom).toBeVisible();
    await expect(openInZoom).toHaveAttribute('href', /^https:\/\/marketplace\.zoom\.us\/zoomapp\/[^/]+\/context\/meeting\/target\/launch\/deeplink$/);
    await expect(page.getByRole('link', { name: 'Open Zoom in browser' })).toHaveAttribute('href', 'https://app.zoom.us');

    // Someone reconnecting already knows the app.
    await expect(page.getByText('Zoom app installed successfully')).toHaveCount(0);
    await expect(page.getByText('Quick Demo: Using in Zoom')).toHaveCount(0);
  });

  test('?welcome=new shows the installed page with the demos', async ({ page }) => {
    await page.goto('/oauth/redirect?welcome=new');

    await expect(page.getByRole('heading', { name: 'Zoom app installed successfully' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Zoom app' })).toBeVisible();
    await expect(page.getByText('Quick Demo: Using in Zoom')).toBeVisible();
    await expect(page.getByText("You're reconnected")).toHaveCount(0);
  });
});
