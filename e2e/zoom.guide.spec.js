import { test, expect } from '@playwright/test';

// Today's panel's guided tour (components/GuideTour.jsx, steps in
// components/guideSteps.js): offered once to someone new by the "New here?"
// note (components/GuideWelcome.jsx), and any time from the LIVE tab's display
// menu. Design B's tour: zoom.new-look.banner.spec.js. Plain browser, Zoom SDK
// absent; the PostHog events are unit-tested.

const CLASSIC = { new_look: false, pro: false, sounds: true };

function session(page, extra = {}) {
  return page.route('**/api/zoom/session', (route) =>
    route.fulfill({ json: { identified: true, uid: 'e2e-guide', entitlement: { plan: 'free' }, flags: CLASSIC, ...extra } })
  );
}

async function openPanel(page, { width = 400, height = 860, speeches = 0, flags = CLASSIC } = {}) {
  await page.setViewportSize({ width, height });
  if (speeches) {
    // A device that has timed speeches here: not new.
    await page.addInitScript((count) => {
      localStorage.setItem('toastmaster_prompts', JSON.stringify({ speechesFinished: count }));
    }, speeches);
  }
  await session(page, { flags });
  await page.goto('/zoom/');
  await expect(displayMenu(page)).toBeVisible();
}

const welcome = (page) => page.locator('[data-announcement-id="guide-welcome"]');
const displayMenu = (page) => page.getByRole('button', { name: /^Display mode:/ });
const classicTabs = (page) => page.getByRole('navigation', { name: 'Tabs' });

const noSidewaysScroll = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

// The ring glides from one step to the next (0.25 s), so both checks retry
// until it settles.

/** The ring's box takes in every part of the step's target. */
async function expectRingAround(page, id) {
  await expect(async () => {
    const spot = await page.getByTestId('guide-tour-spot').boundingBox();
    const target = await page.locator(`[data-tour="${id}"]`).boundingBox();
    expect(spot.x).toBeLessThanOrEqual(target.x + 0.5);
    expect(spot.y).toBeLessThanOrEqual(target.y + 0.5);
    expect(spot.x + spot.width).toBeGreaterThanOrEqual(target.x + target.width - 0.5);
    expect(spot.y + spot.height).toBeGreaterThanOrEqual(target.y + target.height - 0.5);
  }).toPass({ timeout: 3000 });
}

/** The card sits on screen and off the ring, so the part it names shows. */
async function expectCardBesideRing(page) {
  await expect(async () => {
    const [card, spot] = await Promise.all([
      page.getByRole('dialog').boundingBox(),
      page.getByTestId('guide-tour-spot').boundingBox(),
    ]);
    const viewport = page.viewportSize();
    expect(card.y).toBeGreaterThanOrEqual(0);
    expect(card.y + card.height).toBeLessThanOrEqual(viewport.height);
    const overlap = Math.min(card.y + card.height, spot.y + spot.height) - Math.max(card.y, spot.y);
    expect(overlap).toBeLessThanOrEqual(0);
  }).toPass({ timeout: 3000 });
}

for (const width of [360, 400]) {
  test(`at ${width}px someone new is offered the tour above the tabs, and nothing scrolls sideways`, async ({ page }) => {
    await openPanel(page, { width });
    await expect(welcome(page)).toHaveText('New here? A one-minute tour shows you around. Take the tour');
    const [noteBox, tabsBox] = await Promise.all([welcome(page).boundingBox(), classicTabs(page).boundingBox()]);
    expect(noteBox.y + noteBox.height).toBeLessThanOrEqual(tabsBox.y);
    expect(await noSidewaysScroll(page)).toBe(true);
  });
}

test('Take the tour circles each part of the LIVE tab in turn, and the note does not come back', async ({ page }) => {
  await openPanel(page, { width: 360, height: 860 });
  // From another tab: the tour goes to LIVE, where everything it shows is.
  await classicTabs(page).getByRole('button', { name: 'REPORT' }).click();
  await expect(displayMenu(page)).toHaveCount(0);
  await welcome(page).getByRole('button', { name: 'Take the tour' }).click();
  await expect(welcome(page)).toHaveCount(0);

  const steps = [
    ['tabs', 'Agenda, Live, Report'],
    ['poll-tab', 'Poll, at the end'],
    ['speaker', 'Speaker and role'],
    ['timer', 'The timer and your video'],
    ['controls', 'Start, then Finish'],
    ['display', 'Where the colour shows'],
  ];
  for (const [index, [id, title]] of steps.entries()) {
    const card = page.getByRole('dialog', { name: title });
    await expect(card).toBeVisible();
    await expect(card).toContainText(`${index + 1} of ${steps.length}`);
    await expectRingAround(page, id);
    await expectCardBesideRing(page);
    if (id === 'timer') await expectRingAround(page, 'swatches');
    await card.getByRole('button', { name: index === steps.length - 1 ? 'Done' : 'Next' }).click();
  }

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('guide-tour-layer')).toHaveCount(0);
  await page.reload();
  await expect(displayMenu(page)).toBeVisible();
  await expect(welcome(page)).toHaveCount(0);
});

test('the tour shows the POLL tab right after the tabs (with polls on, and locked without)', async ({ page }) => {
  await openPanel(page, { speeches: 3, flags: { ...CLASSIC, polls: true } });
  await displayMenu(page).click();
  await page.getByRole('menuitem', { name: /Take the tour/ }).click();
  const first = page.getByRole('dialog', { name: 'Agenda, Live, Report' });
  await expect(first).toContainText('1 of 6');
  await first.getByRole('button', { name: 'Next' }).click();

  const poll = page.getByRole('dialog', { name: 'Poll, at the end' });
  await expect(poll).toContainText('2 of 6');
  await expect(poll).toContainText('Best Speaker');
  await expect(page.locator('[data-tour="poll-tab"]')).toHaveText('POLL');
  await expectRingAround(page, 'poll-tab');
  await expectCardBesideRing(page);
  await poll.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('dialog', { name: 'Speaker and role' })).toContainText('3 of 6');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the display menu runs the tour again any time, for someone who has timed speeches', async ({ page }) => {
  await openPanel(page, { speeches: 3 });
  await expect(welcome(page)).toHaveCount(0);

  await displayMenu(page).click();
  await page.getByRole('menuitem', { name: /Take the tour/ }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  const first = page.getByRole('dialog', { name: 'Agenda, Live, Report' });
  await expect(first).toContainText('1 of 6');
  await expectRingAround(page, 'tabs');

  // The START button sits under the dim: the click lands on the layer instead.
  const start = page.getByRole('button', { name: 'START' });
  const box = await start.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(first).toBeVisible();
  await expect(page.getByRole('button', { name: 'STOP' })).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a closed "New here?" note stays closed after reopening', async ({ page }) => {
  await openPanel(page);
  await welcome(page).getByRole('button', { name: 'Dismiss' }).click();
  await expect(welcome(page)).toHaveCount(0);
  await page.reload();
  await expect(displayMenu(page)).toBeVisible();
  await expect(welcome(page)).toHaveCount(0);
});

// Someone new: the tour starts by itself, once, only when this is the app's
// first open on this device (empty storage, utils/firstOpen.js) and the Worker
// has never seen the account (POST /api/zoom/first-open, worker/seen.js). That
// check is not part of sign-in, and a device that has opened the app before
// never makes it.
test.describe('the tour starts by itself for someone new', () => {
  /** Answers the first-open check and counts the calls. */
  async function firstOpen(page, newAccount) {
    const calls = [];
    await page.route('**/api/zoom/first-open', (route) => {
      calls.push(route.request().headers().authorization ?? null);
      return route.fulfill({ json: { newAccount } });
    });
    return calls;
  }

  async function openFresh(page, { newAccount, extra = { token: 'e2e-token' } } = {}) {
    await page.setViewportSize({ width: 400, height: 860 });
    const calls = await firstOpen(page, newAccount);
    await session(page, extra);
    await page.goto('/zoom/');
    await expect(displayMenu(page)).toBeVisible();
    return calls;
  }

  test('on a fresh device with a new account, once', async ({ page }) => {
    const calls = await openFresh(page, { newAccount: true });
    const card = page.getByRole('dialog', { name: 'Agenda, Live, Report' });
    await expect(card).toContainText('1 of 6');
    await expectRingAround(page, 'tabs');
    await expect(welcome(page)).toHaveCount(0);
    expect(calls).toEqual(['Bearer e2e-token']);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Not again, and no second check: the device has opened the app now.
    await page.reload();
    await expect(displayMenu(page)).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(welcome(page)).toHaveCount(0);
    expect(calls).toHaveLength(1);
  });

  test('not for an account the Worker has seen, even on a fresh device', async ({ page }) => {
    const calls = await openFresh(page, { newAccount: false });
    await expect.poll(() => calls.length).toBe(1);
    await page.waitForTimeout(1000);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // The note still offers it.
    await expect(welcome(page)).toBeVisible();
  });

  test('a device that has opened the app before never asks', async ({ page }) => {
    await page.addInitScript(() => {
      if (!localStorage.getItem('toastmaster_overlay_mode')) localStorage.setItem('toastmaster_overlay_mode', 'camera');
    });
    const calls = await openFresh(page, { newAccount: true });
    await page.waitForTimeout(1500);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(calls).toHaveLength(0);
  });

  test('a guest never asks', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 860 });
    const calls = await firstOpen(page, true);
    await page.route('**/api/zoom/session', (route) =>
      route.fulfill({ json: { identified: false, isGuest: true, flags: CLASSIC } })
    );
    await page.goto('/zoom/');
    await expect(displayMenu(page)).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page.getByRole('dialog', { name: 'Agenda, Live, Report' })).toHaveCount(0);
    expect(calls).toHaveLength(0);
  });
});
