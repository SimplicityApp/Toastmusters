import { test, expect } from '@playwright/test';
import { PROMOTION } from '../packages/shared/promotion.js';

/**
 * The Pro launch offer on the website: the announcement banner (the `web`
 * surface of packages/shared/announcements.js, apps/web/src/components/
 * SiteAnnouncement.jsx), its line beside the prices on Account, and the offer
 * and "How to get Pro" on the static Pro page (public/pro.html + pro-offer.js,
 * fed by GET /api/promotion).
 *
 * The shipped PROMOTION is dark until the owner sets its terms, so the banner
 * and the Account line are driven by the dev server's preview
 * (PROMOTION_PREVIEW_KEY, packages/shared/promotion.js). The Pro page gets its
 * offer from the Worker, stubbed here; worker/promotion.test.js covers it.
 */

const PREVIEW_KEY = 'toastmaster_promotion_preview';
const DISMISSED_KEY = 'toastmaster_announcements_dismissed';
const OFFER_ID = 'offer-e2e';
const OFFER_TEXT = 'Pro for your club at an introductory price for the first year, then the regular price.';

const FREE = {
  plan: 'free',
  status: null,
  entitled: false,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  source: 'none',
  club: null,
};

/** A live offer, dated around the browser's own clock, as a dev preview. */
function previewOffer(page) {
  return page.addInitScript(
    ([key, id, text]) => {
      const day = 24 * 60 * 60 * 1000;
      localStorage.setItem(
        key,
        JSON.stringify({
          id,
          starts: new Date(Date.now() - day).toISOString(),
          ends: new Date(Date.now() + day).toISOString(),
          lead: 'Launch price:',
          text,
          checkoutLine: 'Launch price applied at checkout.',
          terms: 'Renews at the regular price unless cancelled.',
          link: { label: 'See the offer', url: 'https://www.toastmusters.com/pro#offer' },
        })
      );
    },
    [PREVIEW_KEY, OFFER_ID, OFFER_TEXT]
  );
}

/** The Worker's identity call: signed out by default, `pro` as given. */
function me(page, { pro = true, uid = null } = {}) {
  const flags = { pro, sounds: true };
  return page.route('**/api/me**', (route) => {
    const withFlags = new URL(route.request().url()).searchParams.get('flags') === '1';
    if (uid) return route.fulfill({ json: { uid, entitlement: FREE, ...(withFlags ? { flags } : {}) } });
    return withFlags ? route.fulfill({ json: { uid: null, flags } }) : route.fulfill({ status: 401, json: { error: 'Unauthorized' } });
  });
}

const banner = (page) => page.locator(`[data-testid="announcement-banner"][data-announcement-id="${OFFER_ID}"]`);

test.describe('the announcement banner', () => {
  test('shows the offer on the landing page, and its link opens the offer on this site', async ({ page }) => {
    await previewOffer(page);
    await me(page);
    await page.goto('/');

    await expect(banner(page)).toHaveText(`Launch price: ${OFFER_TEXT} See the offer`);
    await banner(page).getByRole('button', { name: 'See the offer' }).click();
    // This host, not www.toastmusters.com: dev links to dev.
    await expect(page).toHaveURL(/^http:\/\/localhost:3001\/pro#offer$/);
  });

  test('shows on the account page and inside the web timer\'s panel', async ({ page }) => {
    await previewOffer(page);
    await me(page);

    await page.goto('/account');
    await expect(banner(page)).toBeVisible();

    await page.goto('/timer/app');
    await expect(banner(page)).toBeVisible();
    // Above the tabs, inside the panel: the timer below it still fits the window.
    const tabs = page.getByRole('button', { name: /^LIVE$/i }).first();
    await expect(tabs).toBeVisible();
    expect((await banner(page).boundingBox()).y).toBeLessThan((await tabs.boundingBox()).y);
    expect(await page.evaluate(() => document.scrollingElement.scrollHeight <= window.innerHeight + 1)).toBe(true);
  });

  test('a closed offer stays closed after a reload and on the other pages', async ({ page }) => {
    await previewOffer(page);
    await me(page);
    await page.goto('/');
    await banner(page).getByRole('button', { name: 'Dismiss' }).click();
    await expect(banner(page)).toHaveCount(0);
    expect(await page.evaluate((key) => localStorage.getItem(key), DISMISSED_KEY)).toBe(JSON.stringify([OFFER_ID]));

    await page.reload();
    await expect(page.locator('header').first()).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
    await page.goto('/account');
    await expect(page.getByRole('heading', { name: 'Toastmusters Timer' })).toBeVisible();
    await expect(banner(page)).toHaveCount(0);
  });

  test('nothing while pro is off', async ({ page }) => {
    await previewOffer(page);
    await me(page, { pro: false });
    await page.goto('/');
    await expect(page.locator('header').first()).toBeVisible();
    await expect(page.getByTestId('announcement-banner')).toHaveCount(0);
  });

  test('the shipped offer: nothing before it starts, then its own words, with pro on', async ({ page }) => {
    const shipped = page.locator(`[data-testid="announcement-banner"][data-announcement-id="${PROMOTION.id}"]`);
    const starts = PROMOTION.starts ? Date.parse(PROMOTION.starts) : Date.now();
    await me(page);
    await page.clock.setFixedTime(starts - 60_000);
    await page.goto('/');
    await expect(page.locator('header').first()).toBeVisible();
    await expect(shipped).toHaveCount(0);
    if (!PROMOTION.starts) return;

    await page.clock.setFixedTime(starts + 24 * 60 * 60 * 1000);
    await page.reload();
    await expect(shipped).toHaveText(`${PROMOTION.lead} ${PROMOTION.text} ${PROMOTION.link.label}`);
  });
});

test.describe('the line beside the prices on Account', () => {
  test('says the launch price is applied at checkout, while the offer runs', async ({ page }) => {
    await previewOffer(page);
    await me(page, { uid: 'e2e-promotion' });
    await page.goto('/account');

    await expect(page.getByTestId('promotion-line')).toHaveText('Launch price applied at checkout.');
    await expect(page.getByRole('button', { name: /Monthly/ })).toBeVisible();
  });

  test('is not there without an offer', async ({ page }) => {
    // Before the shipped offer starts, so nothing runs.
    await page.clock.setFixedTime((PROMOTION.starts ? Date.parse(PROMOTION.starts) : Date.now()) - 60_000);
    await me(page, { uid: 'e2e-promotion' });
    await page.goto('/account');
    await expect(page.getByRole('button', { name: /Monthly/ })).toBeVisible();
    await expect(page.getByTestId('promotion-line')).toHaveCount(0);
  });
});

test.describe('the static Pro page', () => {
  const promotionAnswer = (page, body) =>
    page.route('**/api/promotion', (route) => route.fulfill({ json: body }));
  const getPro = (page) => page.locator('#get-pro');
  const offer = (page) => page.locator('#offer');

  test('is unchanged until Pro is on sale', async ({ page }) => {
    let asked = false;
    await page.route('**/api/promotion', (route) => {
      asked = true;
      return route.fulfill({ json: { pro: false, promotion: null } });
    });
    await page.goto('/pro');
    await expect(page.getByRole('heading', { name: 'Toastmusters Timer Pro', level: 1 })).toBeVisible();
    await expect.poll(() => asked).toBe(true);
    await expect(getPro(page)).toBeHidden();
  });

  test('says how to buy once Pro is on sale, without an offer', async ({ page }) => {
    await promotionAnswer(page, { pro: true, promotion: null });
    await page.goto('/pro');

    await expect(getPro(page).getByRole('heading', { name: 'How to get Pro' })).toBeVisible();
    await expect(getPro(page)).toContainText('Upgrade to Pro');
    await expect(getPro(page).getByRole('link', { name: 'open your account' })).toHaveAttribute('href', '/account');
    await expect(offer(page)).toBeHidden();
  });

  test('shows the offer while it runs, and goes to it from the banner\'s link', async ({ page }) => {
    await promotionAnswer(page, {
      pro: true,
      promotion: { id: OFFER_ID, lead: 'Launch price:', text: OFFER_TEXT, terms: 'Renews at the regular price unless cancelled.' },
    });
    await page.goto('/pro#offer');

    await expect(offer(page)).toBeVisible();
    await expect(offer(page)).toHaveAttribute('data-promotion-id', OFFER_ID);
    await expect(offer(page)).toContainText(`Launch price: ${OFFER_TEXT}`);
    await expect(offer(page)).toContainText('Renews at the regular price unless cancelled.');
    await expect(offer(page)).toBeInViewport();
  });

  test('stays as it was when the Worker cannot answer', async ({ page }) => {
    await page.route('**/api/promotion', (route) => route.fulfill({ status: 500, body: 'oops' }));
    await page.goto('/pro');
    await expect(page.getByRole('heading', { name: 'Toastmusters Timer Pro', level: 1 })).toBeVisible();
    await expect(getPro(page)).toBeHidden();
  });
});
