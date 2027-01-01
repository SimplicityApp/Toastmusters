import { test, expect } from '@playwright/test';
import { closeSheetWithEscape } from './support/sheet.js';
import { elapse } from './support/clock.js';

// Pro, explained (components/ProFeatures.jsx in components/UpgradeModal.jsx,
// the Pro tour in components/guideSteps.js and hooks/useProTourAutoStart.js,
// the "Open" buttons through utils/panelRequests.js): what is in Pro, each part
// one click away, a tour of it that starts once by itself, and the web page.
// Plain browser, Zoom SDK absent; the PostHog events are unit-tested.

const GRANT = { plan: 'pro', status: 'granted', entitled: true, source: 'grant' };
const FLAGS = { pro: true, sounds: true, new_look: true, polls: true, agenda_ai: true };

// The Pro tour's 2 s start and 1.5 s retries run on the page's clock (support/clock.js).
test.beforeEach(async ({ page }) => {
  await page.clock.install();
});

function session(page, { entitlement = GRANT, flags = FLAGS } = {}) {
  return page.route('**/api/zoom/session', (route) =>
    route.fulfill({ json: { identified: true, uid: 'e2e-pro-help', entitlement, flags } })
  );
}

/** A device that has opened the app before (the Pro tour never starts on a first open). */
function knownDevice(page, { newLook = false, toured = false } = {}) {
  return page.addInitScript(
    ({ newLook, toured }) => {
      if (sessionStorage.getItem('e2e_seeded')) return;
      sessionStorage.setItem('e2e_seeded', '1');
      localStorage.setItem('toastmaster_first_open_at', '1');
      if (newLook) localStorage.setItem('toastmaster_new_look_choice', 'new');
      if (toured) localStorage.setItem('toastmaster_pro_tour_started', '1');
    },
    { newLook, toured }
  );
}

async function expectRingAround(page, id) {
  await expect(async () => {
    const spot = await page.getByTestId('guide-tour-spot').boundingBox();
    const target = await page.locator(`[data-tour="${id}"]`).first().boundingBox();
    expect(spot.x).toBeLessThanOrEqual(target.x + 0.5);
    expect(spot.y).toBeLessThanOrEqual(target.y + 0.5);
    expect(spot.x + spot.width).toBeGreaterThanOrEqual(target.x + target.width - 0.5);
    expect(spot.y + spot.height).toBeGreaterThanOrEqual(target.y + target.height - 0.5);
  }).toPass({ timeout: 3000 });
}

const proButton = (page) => page.locator('footer').getByRole('button', { name: 'Manage your Pro plan' });
const proSheet = (page) => page.getByRole('dialog', { name: 'Toastmasters Timer Pro' });

test('design B: the Pro tour starts once by itself, walks what Pro adds, and ends on the Pro button', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  await knownDevice(page, { newLook: true });
  await session(page);
  await page.goto('/zoom/');
  await expect(page.getByTestId('timer-card')).toBeVisible();

  const steps = [
    ['look-sounds', 'Sounds'],
    ['look-cards', 'Your own cards'],
    ['more', 'Timing rules and your club'],
    ['agenda-tab', 'Agenda, read for you'],
    ['poll-tab', 'Run the vote'],
    ['pro-footer', 'Your Pro'],
  ];
  await elapse(page, 2500);
  for (const [index, [id, title]] of steps.entries()) {
    const card = page.getByRole('dialog', { name: title });
    await expect(card).toBeVisible({ timeout: index === 0 ? 8000 : 3000 });
    await expect(card).toContainText(`${index + 1} of ${steps.length}`);
    await expectRingAround(page, id);
    await card.getByRole('button', { name: index === steps.length - 1 ? 'Done' : 'Next' }).click();
  }
  await expect(page.getByTestId('guide-tour-layer')).toHaveCount(0);

  // Once per device.
  await page.reload();
  await expect(page.getByTestId('timer-card')).toBeVisible();
  await elapse(page, 4000);
  await expect(page.getByTestId('guide-tour-layer')).toHaveCount(0);
});

test('the Pro tour never pulls someone off another tab: it waits for the timer\'s tab', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  await knownDevice(page, { newLook: true });
  await session(page);
  await page.goto('/zoom/');
  await expect(page.getByTestId('timer-card')).toBeVisible();
  const tabs = page.getByRole('navigation', { name: 'Sections' });
  await tabs.getByRole('button', { name: 'Agenda' }).click();
  await elapse(page, 4500);
  await expect(page.getByTestId('guide-tour-layer')).toHaveCount(0);
  await expect(tabs.getByRole('button', { name: 'Agenda' })).toHaveAttribute('aria-current', 'page');
  await tabs.getByRole('button', { name: 'Timer' }).click();
  await elapse(page, 2000);
  await expect(page.getByRole('dialog', { name: 'Sounds' })).toContainText('1 of 6', { timeout: 6000 });
});

test("design B: the Pro sheet says what is in Pro, and each Open goes straight to it", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  await knownDevice(page, { newLook: true, toured: true });
  await session(page);
  await page.goto('/zoom/');
  await expect(page.getByTestId('timer-card')).toBeVisible();

  await proButton(page).click();
  const features = proSheet(page).getByTestId('pro-features');
  await expect(features).toContainText('Sounds');
  await expect(features).toContainText('Off: a chime, a voice or break music');
  await expect(features).toContainText('Agenda, read by AI');
  await expect(features).toContainText('Meeting polls');
  // The club leads. Your own cards are Pro (2026-12-09); what Pro adds to free
  // timing rules and settings is the one "Follows you" row.
  await expect(features.getByRole('listitem').first()).toContainText('Pro for your club');
  await expect(features).toContainText('Up to 3 more people get Pro');
  await expect(features).toContainText('Your own cards');
  await expect(features).toContainText('Follows you to every computer');
  await expect(features).not.toContainText('Settings that follow you');
  await expect(features.getByRole('button', { name: /Open Timing rules/ })).toHaveCount(0);
  await expect(proSheet(page)).toContainText('Nothing to pay: this Pro was given to your account.');
  await expect(proSheet(page).getByRole('button', { name: /Manage billing/ })).toHaveCount(0);
  await expect(proSheet(page).getByLabel('Join your club with a code')).toBeVisible();

  await proSheet(page).getByRole('button', { name: 'Open Sounds' }).click();
  await expect(proSheet(page)).toHaveCount(0);
  await closeSheetWithEscape(page, page.getByRole('dialog', { name: /^Sounds/ }));

  // From another tab, too: the panel goes to the Timer tab and opens Cards. Report has loaded
  // here; a tab still loading has its own tests below.
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Report' }).click();
  await expect(page.getByRole('heading', { name: 'Timing report' })).toBeVisible();
  await proButton(page).click();
  await expect(proSheet(page).getByRole('button', { name: 'Open Your own cards' })).toBeVisible();
  await proSheet(page).getByRole('button', { name: 'Open Your own cards' }).click();
  await expect(proSheet(page)).toHaveCount(0);
  await closeSheetWithEscape(page, page.getByRole('dialog', { name: /^Cards/ }));

  await proButton(page).click();
  await proSheet(page).getByRole('button', { name: 'Open Meeting polls' }).click();
  await expect(page.locator('[data-tour="poll-tab"]')).toHaveAttribute('aria-current', 'page');

  await proButton(page).click();
  await proSheet(page).getByRole('button', { name: /Take the Pro tour/ }).click();
  await expect(page.getByRole('dialog', { name: 'Sounds' })).toContainText('1 of 6');
  await expect(page.getByTestId('timer-card')).toBeVisible();
});

/** Hold back a tab's code. Returns what lets it through, and waits until it has run. */
async function holdBack(page, file) {
  let release;
  const released = new Promise((resolve) => { release = resolve; });
  let ask;
  const asked = new Promise((resolve) => { ask = resolve; });
  await page.route(`**/src/${file}*`, async (route) => {
    ask(route.request().url());
    await released;
    await route.continue();
  });
  return async () => {
    release();
    await page.evaluate((module) => import(module), await asked);
  };
}

const revertToOldLook = (page) => page.getByTestId('new-look-banner').getByRole('button', { name: 'Revert to old look' }).click();

// #373: while a tab's code loads, React keeps the Timer tab mounted but hidden. It still heard
// the Pro sheet's request, before the panel did, and took it: the panel never went back to it.
for (const { tab, file } of [
  { tab: 'Report', file: 'b/ReportTabB.jsx' },
  { tab: 'Agenda', file: 'b/AgendaTabB.jsx' },
  { tab: 'Poll', file: 'components/PollTab.jsx' },
]) {
  for (const { open, sheet } of [
    { open: 'Open Your own cards', sheet: /^Cards/ },
    { open: 'Open Sounds', sheet: /^Sounds/ },
  ]) {
    test(`design B: "${open}" opens its sheet while the ${tab} tab is still loading`, async ({ page }) => {
      await page.setViewportSize({ width: 400, height: 860 });
      await knownDevice(page, { newLook: true, toured: true });
      await session(page);
      const letThrough = await holdBack(page, file);
      await page.goto('/zoom/');
      await expect(page.getByTestId('timer-card')).toBeVisible();
      // To the old look and back. The Timer tab's code is here now, so the tab mounts together with
      // the panel and listens before it, which is what the bug needed. On a first open that depends
      // on how fast the code comes, so a slow run would pass with the bug still there.
      await revertToOldLook(page);
      await page.getByRole('button', { name: 'Use the new look' }).click();
      await expect(page.getByTestId('timer-card')).toBeVisible();
      // Once before, so the Pro sheet's own code is not what is late.
      await proButton(page).click();
      await closeSheetWithEscape(page, proSheet(page));

      const tabs = page.getByRole('navigation', { name: 'Sections' });
      await tabs.getByRole('button', { name: tab }).click();
      await expect(page.getByTestId('timer-card')).toBeHidden();

      await proButton(page).click();
      await proSheet(page).getByRole('button', { name: open }).click();
      await expect(proSheet(page)).toHaveCount(0);
      const opened = page.getByRole('dialog', { name: sheet });
      await expect(opened).toBeVisible();

      // Still there once the tab's code has arrived.
      await letThrough();
      await expect(tabs.getByRole('button', { name: 'Timer' })).toHaveAttribute('aria-current', 'page');
      await closeSheetWithEscape(page, opened);
      await expect(page.getByTestId('timer-card')).toBeVisible();
    });
  }
}

// The same in today's panel. On a first open it mounts before its LIVE tab, and Open worked; back
// from the new look, LIVE mounts first here too.
test("today's panel, back from the new look: Open works while the REPORT tab is still loading", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  await knownDevice(page, { toured: true });
  await session(page);
  const letThrough = await holdBack(page, 'components/ReportTab.jsx');
  await page.goto('/zoom/');
  const live = page.locator('[data-tour="speaker"]');
  await expect(live).toBeVisible();
  await page.getByRole('button', { name: 'Try the new look' }).click();
  await revertToOldLook(page);
  await expect(live).toBeVisible();

  await page.getByRole('navigation', { name: 'Tabs' }).getByRole('button', { name: 'REPORT' }).click();
  await expect(live).toBeHidden();
  await proButton(page).click();
  await proSheet(page).getByRole('button', { name: 'Open Your own cards' }).click();
  const cards = page.getByRole('heading', { name: 'Card Images' });
  await expect(cards).toBeVisible();

  await letThrough();
  await expect(live).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).first().click();
  await expect(cards).toHaveCount(0);
});

test("today's panel: Open goes to the LIVE tab's dialogs, and the Pro tour walks its buttons", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  await knownDevice(page, { toured: true });
  await session(page, { flags: { ...FLAGS, new_look: false } });
  await page.goto('/zoom/');
  await expect(page.getByRole('navigation', { name: 'Tabs' })).toBeVisible();

  await page.getByRole('navigation', { name: 'Tabs' }).getByRole('button', { name: 'AGENDA' }).click();
  await expect(page.getByRole('button', { name: 'Import Text' })).toBeVisible();
  await proButton(page).click();
  await proSheet(page).getByRole('button', { name: 'Open Your own cards' }).click();
  await expect(page.getByRole('heading', { name: 'Card Images' })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).first().click();

  await proButton(page).click();
  await proSheet(page).getByRole('button', { name: /Take the Pro tour/ }).click();
  const steps = ['pro-sounds', 'pro-cards', 'agenda-tab', 'poll-tab', 'pro-footer'];
  for (const [index, id] of steps.entries()) {
    const card = page.getByTestId('guide-tour');
    await expect(card).toHaveAttribute('data-step', id);
    await expect(card).toContainText(`${index + 1} of ${steps.length}`);
    await expectRingAround(page, id);
    await card.getByRole('button', { name: index === steps.length - 1 ? 'Done' : 'Next' }).click();
  }
  await expect(page.getByTestId('guide-tour-layer')).toHaveCount(0);
});

test('a subscriber keeps Manage billing, and no Pro tour starts on a first open', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 860 });
  await session(page, { entitlement: { plan: 'pro', status: 'active', entitled: true, source: 'subscription' } });
  await page.goto('/zoom/');
  await expect(page.getByRole('navigation', { name: 'Tabs' })).toBeVisible();
  await elapse(page, 4000);
  await expect(page.getByTestId('guide-tour-layer')).toHaveCount(0);
  await proButton(page).click();
  await expect(proSheet(page).getByRole('button', { name: /Manage billing/ })).toBeVisible();
});
