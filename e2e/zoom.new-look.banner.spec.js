import { test, expect } from '@playwright/test';
import { chooseNewLook } from './support/newLook.js';

// Design B's banner (b/NewLookBanner.jsx): "The new look is in", with Learn
// more (the guided tour, components/GuideTour.jsx, also under ⋯ → Take the
// tour) and Revert to old look (today's panel on this device, with the way
// back, components/OldLookNote.jsx). Today's panel's tour: zoom.guide.spec.js.
// Plain browser, Zoom SDK absent; the PostHog events are unit-tested.

const NEW_LOOK = { new_look: true, pro: false, sounds: true };

function session(page, flags = NEW_LOOK) {
  return page.route('**/api/zoom/session', (route) =>
    route.fulfill({ json: { identified: true, uid: 'e2e-new-look-banner', entitlement: { plan: 'free' }, flags } })
  );
}

async function openPanel(page, { width = 400, height = 860, flags = NEW_LOOK } = {}) {
  await page.setViewportSize({ width, height });
  // Design B is opt-in until January 30: this device tried it.
  await chooseNewLook(page);
  await session(page, flags);
  await page.goto('/zoom/');
  await expect(page.getByTestId('timer-card')).toBeVisible();
}

const banner = (page) => page.getByTestId('new-look-banner');
const newLookTabs = (page) => page.getByRole('navigation', { name: 'Sections' });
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

/** The card sits on screen and off the ring, so the change it names shows. */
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
  test(`at ${width}px the banner has its two buttons, and nothing scrolls sideways`, async ({ page }) => {
    await openPanel(page, { width });
    await expect(banner(page)).toContainText(
      'The new look is in. A cleaner, more modern timer, for everyone from January 30.'
    );
    await expect(banner(page).getByRole('button', { name: 'Learn more' })).toBeVisible();
    await expect(banner(page).getByRole('button', { name: 'Revert to old look' })).toBeVisible();
    // Above the top row.
    const [bannerBox, tabsBox] = await Promise.all([banner(page).boundingBox(), newLookTabs(page).boundingBox()]);
    expect(bannerBox.y + bannerBox.height).toBeLessThanOrEqual(tabsBox.y);
    expect(await noSidewaysScroll(page)).toBe(true);
  });
}

test('Learn more circles each change in turn, with what it is, and ends on Done', async ({ page }) => {
  await openPanel(page, { width: 360, height: 760 });
  // From another tab: the tour goes to the Timer tab, where most of it is.
  await newLookTabs(page).getByRole('button', { name: 'Report' }).click();
  await expect(page.getByTestId('timer-card')).toHaveCount(0);
  await banner(page).getByRole('button', { name: 'Learn more' }).click();

  const steps = [
    ['tabs', 'Agenda, Timer, Report'],
    ['poll-tab', 'Poll, at the end'],
    ['speaker', 'Speaker and role, on the timer'],
    ['preview', 'Your video, in small'],
    ['controls', 'Start, then Finish'],
    ['look', 'Look & sound'],
    ['more', 'More, under ⋯'],
  ];
  for (const [index, [id, title]] of steps.entries()) {
    const card = page.getByRole('dialog', { name: title });
    await expect(card).toBeVisible();
    await expect(card).toContainText(`${index + 1} of ${steps.length}`);
    await expectRingAround(page, id);
    await expectCardBesideRing(page);
    if (id === 'preview') await expectRingAround(page, 'swatches');
    await card.getByRole('button', { name: index === steps.length - 1 ? 'Done' : 'Next' }).click();
  }

  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('guide-tour-layer')).toHaveCount(0);
  // The banner stays, so the old look is still one click away.
  await expect(banner(page).getByRole('button', { name: 'Revert to old look' })).toBeVisible();
});

test('⋯ → Take the tour runs it again any time, after the banner is closed', async ({ page }) => {
  await openPanel(page);
  await banner(page).getByRole('button', { name: 'Dismiss' }).click();
  await page.reload();
  await expect(page.getByTestId('timer-card')).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
  await newLookTabs(page).getByRole('button', { name: 'Agenda' }).click();

  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Take the tour' }).click();
  const first = page.getByRole('dialog', { name: 'Agenda, Timer, Report' });
  await expect(first).toContainText('1 of 7');
  await expectRingAround(page, 'tabs');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Focus goes back to ⋯.
  await expect(page.getByRole('button', { name: 'More', exact: true })).toBeFocused();
});

test('the tour shows the Poll tab right after the tabs (with polls on, and locked without)', async ({ page }) => {
  await openPanel(page, { flags: { ...NEW_LOOK, polls: true } });
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Take the tour' }).click();
  const first = page.getByRole('dialog', { name: 'Agenda, Timer, Report' });
  await expect(first).toContainText('1 of 7');
  await first.getByRole('button', { name: 'Next' }).click();

  const poll = page.getByRole('dialog', { name: 'Poll, at the end' });
  await expect(poll).toContainText('2 of 7');
  await expect(page.locator('[data-tour="poll-tab"]')).toHaveText('Poll');
  await expectRingAround(page, 'poll-tab');
  await poll.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('dialog', { name: 'Speaker and role, on the timer' })).toContainText('3 of 7');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the tour holds the panel still: a click outside the card does nothing, Escape ends it', async ({ page }) => {
  await openPanel(page);
  await banner(page).getByRole('button', { name: 'Learn more' }).click();
  await expect(page.getByRole('dialog', { name: 'Agenda, Timer, Report' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog', { name: 'Poll, at the end' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog', { name: 'Speaker and role, on the timer' })).toBeVisible();

  // The Start button sits under the dim: the click lands on the layer instead.
  const start = page.getByTestId('timer-card').getByRole('button', { name: 'Start' });
  const box = await start.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByTestId('timer-card').getByRole('button', { name: 'Start' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Speaker and role, on the timer' })).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Revert to old look draws today\'s panel on this device, and its note brings the new look back', async ({ page }) => {
  await openPanel(page);
  await banner(page).getByRole('button', { name: 'Revert to old look' }).click();

  await expect(classicTabs(page)).toBeVisible();
  await expect(newLookTabs(page)).toHaveCount(0);
  const note = page.getByTestId('announcement-banner');
  await expect(note).toHaveAttribute('data-announcement-id', 'old-look');
  await expect(note).toContainText('Old look: you switched back on this device, until January 30.');
  // The pre-launch "Coming soon" notice is about the new look: not for someone who just left it.
  await expect(page.getByText('Coming soon:')).toHaveCount(0);

  // Reopening keeps the choice while the flag stays on.
  await page.reload();
  await expect(classicTabs(page)).toBeVisible();
  await expect(newLookTabs(page)).toHaveCount(0);

  await page.getByRole('button', { name: 'Use the new look' }).click();
  await expect(newLookTabs(page)).toBeVisible();
  await expect(page.getByTestId('timer-card')).toBeVisible();
  await page.reload();
  await expect(newLookTabs(page)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('toastmaster_new_look_choice'))).toBe('new');
});

test('a closed banner stays closed after reopening', async ({ page }) => {
  await openPanel(page);
  await banner(page).getByRole('button', { name: 'Dismiss' }).click();
  await expect(banner(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('timer-card')).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
});
