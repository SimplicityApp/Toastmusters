import { test, expect } from '@playwright/test';
import { skipProTour } from './support/proTour.js';
import { chooseNewLook } from './support/newLook.js';

/**
 * Pro, gated but visible (owner, 2026-12-09): a free user sees what Pro has,
 * locked, and cannot use it; a Pro user sees no lock. Plain browser, Zoom SDK
 * absent, the session stubbed. Covers:
 * - the POLL tab, locked the way Sounds is: greyed, a small lock, still opens
 *   (components/NavTabs.jsx, b/TopBar.jsx);
 * - custom card sets are Pro: a free device keeps its set, locked, and shows
 *   Classic in its place; with Pro the set is back without re-picking; the own
 *   background stays free (packages/shared/cardImages.js customCardSetsLocked,
 *   components/CardSetsPanel.jsx);
 * - the club archive offer on today's Report tab (components/ProLockedNote.jsx).
 * What a locked card set puts on the real video is the Zoom-client spec's job.
 */

const FREE = { plan: 'free', status: null, entitled: false, source: 'none' };
const PRO = { plan: 'pro', status: 'granted', entitled: true, source: 'grant' };
const FLAGS = { pro: true, polls: true, sounds: true, new_look: true };

function session(page, { entitlement = FREE, flags = FLAGS } = {}) {
  return page.route('**/api/zoom/session', (route) =>
    route.fulfill({ json: { identified: true, uid: 'e2e-pro-gating', entitlement, flags } })
  );
}

/** A device with one custom set of its own, chosen: the metadata is what decides which set shows. */
function seedCustomSet(page) {
  return page.addInitScript(() => {
    if (sessionStorage.getItem('e2e_cards_seeded')) return;
    sessionStorage.setItem('e2e_cards_seeded', '1');
    localStorage.setItem(
      'toastmaster_custom_card_images',
      JSON.stringify({ version: 3, selectedSetId: 'custom-1', customSets: [{ id: 'custom-1', colors: ['green'] }] })
    );
  });
}

test.beforeEach(async ({ page }) => {
  await skipProTour(page);
});

test.describe("today's panel", () => {
  test('the POLL tab is greyed with a lock for a free plan, still opens, and is plain for Pro', async ({ page }) => {
    await session(page, { flags: { ...FLAGS, new_look: false } });
    await page.goto('/zoom/');
    const tabs = page.getByRole('navigation', { name: 'Tabs' });
    const poll = tabs.getByRole('button', { name: 'POLL' });
    await expect(poll).toHaveAttribute('data-locked', 'true');
    await expect(poll.getByTestId('poll-tab-lock')).toBeVisible();
    await expect(poll).toHaveAttribute('data-tooltip', /Running a poll is a Pro feature/);
    await poll.click();
    await expect(page.getByText(/Running a poll is a Pro feature/).first()).toBeVisible();
  });

  test('the POLL tab has no lock for Pro', async ({ page }) => {
    await session(page, { entitlement: PRO, flags: { ...FLAGS, new_look: false } });
    await page.goto('/zoom/');
    const poll = page.getByRole('navigation', { name: 'Tabs' }).getByRole('button', { name: 'POLL' });
    await expect(poll).toBeVisible();
    await expect(poll).not.toHaveAttribute('data-locked', 'true');
    await expect(poll.getByTestId('poll-tab-lock')).toHaveCount(0);
  });

  test('a free device keeps its card set, locked, with Classic on show and the own background free', async ({ page }) => {
    await seedCustomSet(page);
    await session(page, { flags: { ...FLAGS, new_look: false } });
    await page.goto('/zoom/');
    await page.getByRole('button', { name: 'Customize card images' }).click();

    const custom = page.getByRole('radio', { name: /Custom 1/ });
    await expect(custom).toHaveAttribute('data-locked', 'true');
    await expect(custom).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByRole('radio', { name: /^Classic/ })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('custom-cards-locked')).toContainText('Your saved sets are kept');
    // The own background is not a card set: free, as before.
    await expect(page.getByRole('button', { name: 'Upload my background' })).toBeEnabled();

    // Choosing the locked set offers Pro and switches nothing.
    await custom.click();
    await expect(page.locator('#upgrade-modal-title')).toBeVisible();
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('toastmaster_custom_card_images')));
    expect(stored).toEqual({ version: 3, selectedSetId: 'custom-1', customSets: [{ id: 'custom-1', colors: ['green'] }] });
  });

  test('with Pro the same set is back on show, unlocked, without picking it again', async ({ page }) => {
    await seedCustomSet(page);
    await session(page, { entitlement: PRO, flags: { ...FLAGS, new_look: false } });
    await page.goto('/zoom/');
    await page.getByRole('button', { name: 'Customize card images' }).click();
    const custom = page.getByRole('radio', { name: /Custom 1/ });
    await expect(custom).toHaveAttribute('aria-checked', 'true');
    await expect(custom).not.toHaveAttribute('data-locked', 'true');
    await expect(page.getByTestId('custom-cards-locked')).toHaveCount(0);
  });

  test('while pro is dark nothing locks: the set shows, as it always did', async ({ page }) => {
    await seedCustomSet(page);
    await session(page, { flags: { new_look: false } });
    await page.goto('/zoom/');
    await expect(page.getByRole('navigation', { name: 'Tabs' }).getByRole('button', { name: 'LIVE' })).toBeVisible();
    await page.getByRole('button', { name: 'Customize card images' }).click();
    await expect(page.getByRole('radio', { name: /Custom 1/ })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('custom-cards-locked')).toHaveCount(0);
  });

  test("the club archive shows on the Report tab, locked, once there is a speech", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'toastmaster_reports',
        JSON.stringify([{ speechId: 's1', name: 'Ana', role: 'Standard Speech', duration: '5:30', color: 'green', comments: '', disqualified: false, finishedAt: 1 }])
      );
    });
    await session(page, { flags: { ...FLAGS, new_look: false } });
    await page.goto('/zoom/');
    await page.getByRole('navigation', { name: 'Tabs' }).getByRole('button', { name: 'REPORT' }).click();
    const offer = page.getByTestId('report-archive-locked');
    await expect(offer).toContainText("saved to your club's history");
    await offer.getByRole('button', { name: 'See Pro' }).click();
    await expect(page.locator('#upgrade-modal-title')).toBeVisible();
  });
});

test.describe('design B', () => {
  test.beforeEach(async ({ page }) => {
    await chooseNewLook(page);
  });

  test('the Poll tab is greyed with a lock for a free plan, still opens, and is plain for Pro', async ({ page }) => {
    await session(page);
    await page.goto('/zoom/');
    const poll = page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Poll' });
    await expect(poll).toHaveAttribute('data-locked', 'true');
    await expect(poll.getByTestId('poll-tab-lock')).toBeVisible();
    await poll.click();
    await expect(poll).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText(/Running a poll is a Pro feature/).first()).toBeVisible();
  });

  test('the Poll tab has no lock for Pro', async ({ page }) => {
    await session(page, { entitlement: PRO });
    await page.goto('/zoom/');
    const poll = page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Poll' });
    await expect(poll).toBeVisible();
    await expect(poll).not.toHaveAttribute('data-locked', 'true');
  });

  test("a free device's Cards row reads Classic, its set is locked in the sheet, and Pro brings it back", async ({ page }) => {
    await seedCustomSet(page);
    await session(page);
    await page.goto('/zoom/');
    const cardsRow = page.locator('[data-tour="look-cards"]');
    await expect(cardsRow).toContainText('Classic');
    await cardsRow.click();
    const custom = page.getByRole('radio', { name: /Custom 1/ });
    await expect(custom).toHaveAttribute('data-locked', 'true');
    await expect(page.getByTestId('custom-cards-locked')).toBeVisible();
  });

  test("a Pro device's Cards row reads its own set", async ({ page }) => {
    await seedCustomSet(page);
    await session(page, { entitlement: PRO });
    await page.goto('/zoom/');
    await expect(page.locator('[data-tour="look-cards"]')).toContainText('Custom 1');
  });
});
