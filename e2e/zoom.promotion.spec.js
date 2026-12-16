import { test, expect } from '@playwright/test';

/**
 * The Pro launch offer in the Zoom app: its line beside the Monthly / Yearly
 * buttons in the Upgrade dialog (components/UpgradeModal.jsx) and its
 * announcement above the tabs (components/AnnouncementBanner.jsx). Plain
 * browser, Zoom SDK absent, the session stubbed.
 *
 * The shipped PROMOTION (packages/shared/promotion.js) is dark until the owner
 * sets its terms, so a live offer comes from the dev server's preview
 * (PROMOTION_PREVIEW_KEY). What the real client shows is the
 * announcement-banner and pro-launch Zoom-client specs' job.
 */

const PREVIEW_KEY = 'toastmaster_promotion_preview';
const OFFER_ID = 'offer-e2e';
const FREE = { plan: 'free', status: null, entitled: false, source: 'none' };

function previewOffer(page) {
  return page.addInitScript(
    ([key, id]) => {
      const day = 24 * 60 * 60 * 1000;
      localStorage.setItem(
        key,
        JSON.stringify({
          id,
          starts: new Date(Date.now() - day).toISOString(),
          ends: new Date(Date.now() + day).toISOString(),
          lead: 'Launch price:',
          text: 'Pro for your club at an introductory price for the first year.',
          checkoutLine: 'Launch price applied at checkout.',
          terms: 'Renews at the regular price unless cancelled.',
          link: { label: 'See the offer', url: 'https://www.toastmusters.com/pro#offer' },
        })
      );
    },
    [PREVIEW_KEY, OFFER_ID]
  );
}

function session(page, flags) {
  return page.route('**/api/zoom/session', (route) =>
    route.fulfill({ json: { identified: true, uid: 'e2e-promotion', entitlement: FREE, flags } })
  );
}

async function openUpgrade(page) {
  await page.goto('/zoom/');
  await page.locator('footer').getByRole('button', { name: /upgrade to pro/i }).click();
  const dialog = page.getByRole('dialog', { name: 'One Pro account for your whole club' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('the Upgrade dialog says the launch price is applied at checkout, beside the prices', async ({ page }) => {
  await previewOffer(page);
  await session(page, { pro: true, sounds: true });
  const dialog = await openUpgrade(page);

  const line = dialog.getByTestId('promotion-line');
  await expect(line).toHaveText('Launch price applied at checkout.');
  const monthly = dialog.getByRole('button', { name: /Monthly/ });
  await expect(monthly).toBeVisible();
  expect((await line.boundingBox()).y).toBeLessThan((await monthly.boundingBox()).y);
  await expect(dialog.getByText('Opens a secure Stripe page in your browser. Prices are shown there.')).toBeVisible();
});

test('the offer is announced above the tabs while pro is on', async ({ page }) => {
  await previewOffer(page);
  await session(page, { pro: true, sounds: true });
  await page.goto('/zoom/');
  const banner = page.locator(`[data-testid="announcement-banner"][data-announcement-id="${OFFER_ID}"]`);
  await expect(banner).toContainText('Launch price: Pro for your club at an introductory price for the first year.');
  await expect(banner.getByRole('button', { name: 'See the offer' })).toBeVisible();
});

test('no line and no announcement for the shipped offer until its terms are set', async ({ page }) => {
  await session(page, { pro: true, sounds: true });
  const dialog = await openUpgrade(page);
  await expect(dialog.getByRole('button', { name: /Monthly/ })).toBeVisible();
  await expect(dialog.getByTestId('promotion-line')).toHaveCount(0);
  await expect(page.locator('[data-testid="announcement-banner"][data-announcement-id^="pro-launch"]')).toHaveCount(0);
});
