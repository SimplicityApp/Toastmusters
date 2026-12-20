import { PRO_URL } from './appLinks.js';

/**
 * The Pro launch promotion: its dates and every word the apps say about it.
 *
 * One object feeds four places:
 * - the announcement above the tabs in the Zoom app and on the website
 *   (ANNOUNCEMENTS in announcements.js): `lead`, `text`, `link`;
 * - the line beside the Monthly / Yearly buttons, in the Zoom app's Upgrade
 *   dialog and on the website's Account page: `checkoutLine`;
 * - the offer on the static Pro page (apps/web/public/pro.html, through
 *   GET /api/promotion in worker/promotion.js): `lead`, `text`, `terms`.
 *
 * Dark until the owner sets the terms. Nothing shows anywhere until `starts`
 * and `ends` are both set and no copy still holds an `[OWNER:` placeholder,
 * and even then only inside those dates and only where the `pro` release flag
 * is on. The discount itself is applied at checkout by the Worker var
 * CHECKOUT_PROMOTION_CODE (wrangler.jsonc, worker/billing.js): set both, or the
 * apps promise a price Stripe does not charge. docs/BILLING.md has the steps.
 *
 * The copy (Canada's Competition Act ordinary-price rules apply): call it an
 * introductory or launch price that renews at the regular price, and say what
 * that regular price is. No "was CA$X, now CA$Y" and no "N% off": Pro has never
 * sold at any price, so there is no ordinary price to compare against.
 *
 * Fields:
 * - `id`            never reused. It is also the announcement's id, which is
 *                   what a dismissal remembers: a new offer gets a new id.
 * - `starts`, `ends` ISO 8601 with an offset, e.g. '2027-01-05T00:00:00-05:00'.
 *                   Shown from `starts` until `ends`.
 * - `lead`          bold opener, e.g. "Launch price:".
 * - `text`          one sentence. Two lines at most in the Zoom side panel.
 * - `checkoutLine`  one short line beside the price buttons.
 * - `terms`         the fine print under the offer on the Pro page.
 * - `link`          { label, url }: where the announcement points.
 */
// The owner's terms (2026-12-17): CA$20 off the first invoice with the Stripe
// promotion code LAUNCH2027 (docs/BILLING.md), so CA$39.99 for the first year
// on Yearly and the first month free on Monthly. Draft copy, to be fine-tuned;
// the banner line was measured at two lines in a 360 px Zoom panel, so keep any
// rewrite about as short. `ends` matches the promotion code's expiry. `starts`
// is launch day: the owner moved it from Wed 2026-12-23 to Sun 2026-12-20.
export const PROMOTION = Object.freeze({
  id: 'pro-launch-2026-12',
  starts: '2026-12-20T00:00:00-05:00',
  ends: '2027-02-28T23:59:00-05:00',
  lead: 'Launch price:',
  text: 'CA$39.99 for your first year of Pro, then CA$59.99.',
  checkoutLine: 'Launch price at checkout: first year CA$39.99 on Yearly, first month free on Monthly.',
  terms:
    'Introductory price for subscriptions started by February 28, 2027. Yearly: CA$39.99 for the first year, then CA$59.99 a year. Monthly: the first month free, then CA$7.99 a month. Renews at the regular price until cancelled; cancel any time. Prices in Canadian dollars.',
  link: Object.freeze({ label: 'See the offer', url: `${PRO_URL}#offer` }),
});

/** Marks copy the owner has not written yet. */
export const PROMOTION_PLACEHOLDER = '[OWNER:';

const COPY_FIELDS = ['lead', 'text', 'checkoutLine', 'terms'];

/** Whether any of its copy is still a placeholder. */
export function promotionHasPlaceholders(promotion) {
  if (!promotion) return true;
  return [...COPY_FIELDS.map((field) => promotion[field]), promotion.link?.label].some(
    (value) => typeof value === 'string' && value.includes(PROMOTION_PLACEHOLDER)
  );
}

function parseDate(value) {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Whether the owner has set the terms: an id, real copy, and both dates in
 * order. Says nothing about today; see isPromotionLive.
 */
export function isPromotionReady(promotion) {
  if (!promotion?.id || !promotion.text) return false;
  if (promotionHasPlaceholders(promotion)) return false;
  const starts = parseDate(promotion.starts);
  const ends = parseDate(promotion.ends);
  return starts !== null && ends !== null && starts < ends;
}

/** Ready, and inside its dates now: from `starts` until `ends`. */
export function isPromotionLive(promotion, now = Date.now()) {
  if (!isPromotionReady(promotion)) return false;
  return now >= parseDate(promotion.starts) && now < parseDate(promotion.ends);
}

/**
 * Seen only on a dev server and in tests: a promotion to try copy with before
 * the terms are set. `localStorage[PROMOTION_PREVIEW_KEY]` holds one as JSON,
 * with every field; the page needs a reload. `import.meta.env.DEV` is false
 * in a production build, so no visitor can preview anything, and the Worker
 * has neither, so it always serves PROMOTION.
 */
export const PROMOTION_PREVIEW_KEY = 'toastmaster_promotion_preview';

function previewPromotion() {
  if (!import.meta.env?.DEV) return null;
  try {
    const raw = globalThis.localStorage?.getItem(PROMOTION_PREVIEW_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.freeze(parsed) : null;
  } catch {
    return null;
  }
}

/** The promotion this app shows: PROMOTION, or a dev preview of one. */
export function currentPromotion() {
  return previewPromotion() ?? PROMOTION;
}

/**
 * The promotion as an announcement (announcements.js). Its own dates bound
 * it, and it waits for the `pro` flag: an offer on a plan nobody can buy yet
 * would be a promise the Upgrade button cannot keep.
 */
export function promotionAnnouncement(promotion) {
  return Object.freeze({
    id: promotion.id,
    lead: promotion.lead,
    text: promotion.text,
    tone: 'info',
    surfaces: Object.freeze(['zoom', 'web']),
    starts: promotion.starts ?? undefined,
    ends: promotion.ends ?? undefined,
    link: promotion.link,
    when: ({ flags }) => flags.pro === true && isPromotionReady(promotion),
  });
}

/**
 * The line beside the price buttons, or null when there is no offer to show.
 * The caller checks the `pro` flag; the dialogs it sits in need it anyway.
 */
export function promotionCheckoutLine(promotion = currentPromotion(), now = Date.now()) {
  return isPromotionLive(promotion, now) && promotion.checkoutLine ? promotion.checkoutLine : null;
}
