import { test, expect } from '@playwright/test';
import { skipProTour } from './support/proTour.js';
import { chooseNewLook } from './support/newLook.js';

// A Pro device here is not about the Pro tour: it never starts over these steps.
test.beforeEach(async ({ page }) => {
  await skipProTour(page);
});

/**
 * Copying where navigator.clipboard is refused, as in Zoom.
 *
 * Zoom refuses its apps navigator.clipboard (desktop 7.2.5 rejects writeText),
 * yet Ctrl+C works there: it runs the webview's own "copy" command. The Copy
 * buttons now run that command too (packages/shared/copyText.js). Here the
 * page's navigator.clipboard refuses every write, as Zoom's does, and each copy
 * must still land. Runs in Chromium and WebKit (playwright.config.js). The real
 * Zoom client is e2e/zoom-client/new-look.md NL-14.
 */

/** navigator.clipboard refuses, as in Zoom; every "copy" command is recorded. */
function refuseClipboardLikeZoom() {
  window.__copies = [];
  window.__refusals = 0;
  const real = navigator.clipboard;
  window.__realClipboard = real;
  const refuse = () => {
    window.__refusals += 1;
    return Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'));
  };
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: refuse, write: refuse, readText: () => real.readText() },
  });
  // What the command copies: the selection in the focused field.
  document.addEventListener(
    'copy',
    () => {
      const el = document.activeElement;
      window.__copies.push(el && 'value' in el ? el.value.slice(el.selectionStart, el.selectionEnd) : String(document.getSelection()));
    },
    true
  );
}

const copies = (page) => page.evaluate(() => window.__copies);
const refusals = (page) => page.evaluate(() => window.__refusals);

/** Chromium only: the real clipboard, read back. WebKit has no clipboard-read permission to grant. */
async function realClipboard(page, browserName) {
  if (browserName !== 'chromium') return null;
  return page.evaluate(() => window.__realClipboard.readText());
}

test.beforeEach(async ({ page, context, browserName }) => {
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-read']);
  await page.addInitScript(refuseClipboardLikeZoom);
});

test('new look: Copy report copies the report, and no fallback sheet opens', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  await chooseNewLook(page);
  await page.route('**/api/zoom/session', (route) =>
    route.fulfill({ json: { identified: true, uid: 'e2e-copy', entitlement: { plan: 'free' }, flags: { new_look: true, pro: false, sounds: true } } })
  );
  await page.goto('/zoom/');
  await expect(page.getByTestId('timer-card')).toBeVisible();
  const tab = (name) => page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name });

  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByTestId('timer-display')).not.toHaveText('00:00', { timeout: 4000 });
  await page.getByRole('button', { name: 'Finish' }).click();
  await tab('Report').click();
  await expect(page.getByRole('list', { name: 'Speeches timed' }).getByRole('listitem')).toHaveCount(1);

  await page.getByRole('button', { name: 'Copy report' }).click();

  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Copy the report' })).toHaveCount(0);
  const [copied] = await copies(page);
  expect(copied).toMatch(/^Name\tRole\tDuration\tStatus\tOver time\tComments\n.*\t.+\t\d\d:\d\d\t/);
  // Copied by the command, so navigator.clipboard was never asked.
  expect(await refusals(page)).toBe(0);
  const real = await realClipboard(page, browserName);
  if (real !== null) expect(real).toBe(copied);
});

test('classic look: Copy Report to Clipboard copies the report', async ({ page, browserName }) => {
  await page.goto('/zoom/');
  await page.getByPlaceholder('Type speaker name...').fill('Copy Speaker');
  await page.getByRole('button', { name: /START/i }).click();
  await page.waitForTimeout(1000);
  await page.getByRole('button', { name: /FINISH/i }).click();
  await page.getByRole('button', { name: /REPORT/i }).click();
  await expect(page.getByText('Copy Speaker')).toBeVisible();

  await page.getByRole('button', { name: 'Copy Report to Clipboard' }).click();

  await expect(page.getByText('Copied!')).toBeVisible();
  await expect(page.getByText('Copy Report Data')).toHaveCount(0);
  const [copied] = await copies(page);
  expect(copied).toContain('\nCopy Speaker\t');
  const real = await realClipboard(page, browserName);
  if (real !== null) expect(real).toBe(copied);
});

test('poll: Copy link copies the voting link', async ({ page, browserName }) => {
  const pollId = 'ABCDEFGHJKMNPQRS';
  const voteUrl = `https://www.timer-dev.simple-tech.app/vote/${pollId}`;
  await page.route('**/api/zoom/session', (route) =>
    route.fulfill({
      json: {
        identified: true,
        uid: 'e2e-copy-poll',
        entitlement: { plan: 'pro', status: 'active', entitled: true, source: 'subscription' },
        flags: { pro: true, polls: true },
      },
    })
  );
  await page.route('**/api/polls/current', (route) => route.fulfill({ status: 404, json: { error: 'not_found' } }));
  await page.route('**/api/polls', (route) =>
    route.request().method() === 'POST' ? route.fulfill({ status: 201, json: { id: pollId, url: voteUrl } }) : route.fallback()
  );
  await page.route(`**/api/polls/${pollId}/results`, (route) =>
    route.fulfill({ json: { status: 'open', counts: [[0, 0], [0], [0, 0, 0]] } })
  );

  await page.goto('/zoom/');
  await page.getByRole('button', { name: 'POLL', exact: true }).click();
  await page.getByRole('button', { name: /open poll/i }).click();
  await page.getByRole('button', { name: /copy link/i }).click();

  await expect(page.getByText('Link copied.')).toBeVisible();
  expect(await copies(page)).toEqual([voteUrl]);
  const real = await realClipboard(page, browserName);
  if (real !== null) expect(real).toBe(voteUrl);
});
