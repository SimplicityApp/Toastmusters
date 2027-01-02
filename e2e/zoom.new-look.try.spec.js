import { test, expect } from '@playwright/test';

// Until design B becomes everyone's panel on January 30, today's panel is the
// default even with `new_look` on, and offers "Try the new look"
// (components/OldLookBanner.jsx): design B on this device, kept across reloads,
// with the way back on its banner and under ⋯; with the flag off, nobody is
// offered it and every device that tried it goes back. With its banners closed,
// today's panel keeps "Use the new look" at the end of the display menu
// (components/OverlayModeMenu.jsx). Plain browser, Zoom SDK
// absent; the PostHog events are unit-tested.

const TRY_ON = { new_look: true, pro: false, sounds: true };
const TRY_OFF = { new_look: false, pro: false, sounds: true };

/** Answers the session with `flags`; call again to change them before a reload. */
async function session(page, flags) {
  await page.unroute('**/api/zoom/session');
  await page.route('**/api/zoom/session', (route) =>
    route.fulfill({ json: { identified: true, uid: 'e2e-new-look-try', entitlement: { plan: 'free' }, flags } })
  );
}

async function openPanel(page, flags = TRY_ON, { width = 400, height = 860 } = {}) {
  await page.setViewportSize({ width, height });
  await session(page, flags);
  await page.goto('/zoom/');
}

const offer = (page) => page.getByTestId('new-look-try-banner');
const classicTabs = (page) => page.getByRole('navigation', { name: 'Tabs' });
const newLookTabs = (page) => page.getByRole('navigation', { name: 'Sections' });
const choice = (page) => page.evaluate(() => localStorage.getItem('toastmaster_new_look_choice'));

const displayMenu = (page) => page.getByRole('button', { name: /^Display mode:/ });
const menuNewLook = (page) => page.getByRole('menuitem', { name: /Use the new look/ });

const noSidewaysScroll = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

for (const width of [360, 400]) {
  test(`at ${width}px, with new_look on, today's panel is still the default and offers the new look, alone`, async ({ page }) => {
    await openPanel(page, TRY_ON, { width });
    await expect(page.getByTestId('timer-card')).toHaveCount(0);
    await expect(offer(page)).toContainText(
      "A more modern look is ready. Try it now: it becomes everyone's timer on January 30."
    );
    await expect(offer(page).getByRole('button', { name: 'Try the new look' })).toBeVisible();
    await expect(offer(page).getByRole('button', { name: 'Take the tour' })).toBeVisible();
    const [offerBox, tabsBox] = await Promise.all([offer(page).boundingBox(), classicTabs(page).boundingBox()]);
    expect(offerBox.y + offerBox.height).toBeLessThanOrEqual(tabsBox.y);
    // No "Coming soon" notice and no "New here?" note beside it.
    await expect(page.getByTestId('announcement-banner')).toHaveCount(0);
    expect(await noSidewaysScroll(page)).toBe(true);
  });
}

test('no offer while new_look is off', async ({ page }) => {
  await openPanel(page, TRY_OFF);
  await expect(page.getByRole('button', { name: /^Display mode:/ })).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Try the new look' })).toHaveCount(0);
});

test('Take the tour on the offer walks today\'s panel and leaves the offer up', async ({ page }) => {
  await openPanel(page);
  await offer(page).getByRole('button', { name: 'Take the tour' }).click();
  const card = page.getByRole('dialog', { name: 'Agenda, Live, Report' });
  await expect(card).toContainText('1 of 6');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(offer(page)).toBeVisible();
});

test('Try the new look keeps design B across reloads; ⋯ → Back to the old look returns, with the way back', async ({ page }) => {
  await openPanel(page);
  await offer(page).getByRole('button', { name: 'Try the new look' }).click();
  await expect(newLookTabs(page)).toBeVisible();
  await expect(page.getByTestId('timer-card')).toBeVisible();
  expect(await choice(page)).toBe('new');

  await page.reload();
  await expect(page.getByTestId('timer-card')).toBeVisible();
  await expect(classicTabs(page)).toHaveCount(0);

  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Back to the old look' }).click();
  await expect(classicTabs(page)).toBeVisible();
  expect(await choice(page)).toBe('old');
  // The way back to the new look, not the offer.
  await expect(offer(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Use the new look' })).toBeVisible();
  await page.getByRole('button', { name: 'Use the new look' }).click();
  await expect(page.getByTestId('timer-card')).toBeVisible();
});

test('times set for the Custom role stay when the panel changes look (#379)', async ({ page }) => {
  await openPanel(page);
  await page.locator('select').selectOption('Custom');
  await page.getByRole('button', { name: 'seconds', exact: true }).click();
  for (const [field, seconds] of [['green', '15'], ['yellow', '30'], ['red', '45']]) {
    await page.locator(`[data-ph-capture-attribute-control="time-${field}-seconds"]`).fill(seconds);
  }
  await offer(page).getByRole('button', { name: 'Try the new look' }).click();

  const card = page.getByTestId('timer-card');
  await expect(card).toContainText('Ready · green at 0:15');
  await expect(page.getByLabel('Green', { exact: true })).toHaveValue('15');
  await card.getByRole('button', { name: 'Start' }).click();
  await expect(card).toContainText('Blue · green at 0:15');
});

test('turning new_look off sends a device that tried it back to today\'s panel', async ({ page }) => {
  await openPanel(page);
  await offer(page).getByRole('button', { name: 'Try the new look' }).click();
  await expect(page.getByTestId('timer-card')).toBeVisible();

  await session(page, TRY_OFF);
  await page.reload();
  await expect(classicTabs(page)).toBeVisible();
  await expect(page.getByTestId('timer-card')).toHaveCount(0);
  await expect(offer(page)).toHaveCount(0);
});

test('a closed offer stays closed after reopening', async ({ page }) => {
  await openPanel(page);
  await offer(page).getByRole('button', { name: 'Dismiss' }).click();
  await expect(offer(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('button', { name: /^Display mode:/ })).toBeVisible();
  await expect(offer(page)).toHaveCount(0);
});

for (const width of [360, 400]) {
  test(`at ${width}px, with the offer closed, the display menu still leads to the new look`, async ({ page }) => {
    await openPanel(page, TRY_ON, { width, height: 700 });
    await offer(page).getByRole('button', { name: 'Dismiss' }).click();
    await page.reload();
    await displayMenu(page).click();
    // Last in the menu, on screen without a sideways scroll.
    await expect(page.getByRole('menuitem').last()).toHaveText(/Use the new look.*For everyone from January 30/);
    await menuNewLook(page).scrollIntoViewIfNeeded();
    await expect(menuNewLook(page)).toBeInViewport({ ratio: 1 });
    expect(await noSidewaysScroll(page)).toBe(true);

    await menuNewLook(page).click();
    await expect(page.getByTestId('timer-card')).toBeVisible();
    await expect(classicTabs(page)).toHaveCount(0);
    expect(await choice(page)).toBe('new');
    await page.reload();
    await expect(page.getByTestId('timer-card')).toBeVisible();
  });
}

test('back on the old look with its note closed, the display menu still leads to the new look', async ({ page }) => {
  await openPanel(page);
  await offer(page).getByRole('button', { name: 'Try the new look' }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Back to the old look' }).click();
  await page.getByTestId('announcement-banner').getByRole('button', { name: 'Dismiss' }).click();
  await page.reload();
  await expect(displayMenu(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Use the new look' })).toHaveCount(0);

  await displayMenu(page).click();
  await menuNewLook(page).click();
  await expect(page.getByTestId('timer-card')).toBeVisible();
  expect(await choice(page)).toBe('new');
});

test('the display menu does not mention the new look while new_look is off', async ({ page }) => {
  await openPanel(page, TRY_OFF);
  await displayMenu(page).click();
  await expect(page.getByRole('menuitem', { name: /Take the tour/ })).toBeVisible();
  await expect(menuNewLook(page)).toHaveCount(0);
});
