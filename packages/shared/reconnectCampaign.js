/**
 * The reauthorization campaign that follows a Zoom scope update (#246).
 *
 * When Zoom approves an update that adds or changes the app's OAuth scopes,
 * existing users keep their old grant for 90 days. After that Zoom drops it,
 * and the next time they click the app Zoom sends them to our website instead
 * of opening the timer. For that stretch the homepage tells everyone how to
 * approve the update (apps/web/src/components/ReconnectBanner.jsx), whether or
 * not the browser carries the tt_approved mark (worker/reconnect.js). The mark
 * is host-only, and the December 2026 update also moves the website to
 * www.toastmusters.com, where no mark set on the old host can be read.
 *
 * One value to set, on the day Zoom approves the update: `approvedOn`. The
 * deadline and the banner's window follow from it. Null means no campaign is
 * running. The steps around it are in docs/ZOOM_SCOPE_UPDATE_RUNBOOK.md.
 */
export const RECONNECT_CAMPAIGN = Object.freeze({
  // The update this campaign follows. The next scope update gets a new id, so
  // analytics can tell one cohort from the next.
  id: 'scopes-2026-12',
  // 'YYYY-MM-DD', the day the update went live (read as UTC midnight). Zoom
  // approved it on 2026-12-15; the owner activated it on 2026-12-20, launch day.
  approvedOn: '2026-12-20',
});

/** How long Zoom keeps a grant made before the update. */
export const GRANT_GRACE_DAYS = 90;

/** How long the banner stays up after the deadline, for users who come back late. */
export const BANNER_TAIL_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Where a visit to /reconnect came from, as the page reports it in analytics.
 * The Worker's redirect and the homepage's links put one in the URL
 * (`/reconnect?source=…`); the page maps anything else to OTHER, and no source
 * at all to DIRECT, so a hand-edited URL never invents a new value.
 *
 * MARKED_ROOT is the only one that says the browser carries the tt_approved
 * mark: that cookie is HttpOnly, so the page cannot read it itself.
 */
export const RECONNECT_SOURCE = Object.freeze({
  // The Worker's 302 from a bare / in a marked browser (worker/reconnect.js).
  MARKED_ROOT: 'marked_root',
  // The homepage hero's "Already use the Zoom app? Reconnect it".
  HOMEPAGE_LINK: 'homepage_link',
  // The campaign banner the homepage had until 2026-12-23. Its note beside "Add to
  // Zoom" (ReconnectBanner.jsx) goes straight to Zoom; old links still arrive.
  HOMEPAGE_BANNER: 'homepage_banner',
  DIRECT: 'direct',
  OTHER: 'other',
});

const KNOWN_SOURCES = new Set([
  RECONNECT_SOURCE.MARKED_ROOT,
  RECONNECT_SOURCE.HOMEPAGE_LINK,
  RECONNECT_SOURCE.HOMEPAGE_BANNER,
]);

/**
 * The `source` a /reconnect visit reports, from its ?source= value.
 *
 * @param {string|null|undefined} value
 * @returns {string} one of RECONNECT_SOURCE's values
 */
export function reconnectSource(value) {
  if (value === null || value === undefined || value === '') return RECONNECT_SOURCE.DIRECT;
  return KNOWN_SOURCES.has(value) ? value : RECONNECT_SOURCE.OTHER;
}

/** UTC midnight of a 'YYYY-MM-DD' day, or null for anything else. */
function parseDay(day) {
  if (typeof day !== 'string' || !DAY_PATTERN.test(day)) return null;
  const time = Date.parse(`${day}T00:00:00Z`);
  // Date.parse rolls 2027-02-30 over to March; only a real calendar day counts.
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== day) return null;
  return time;
}

/**
 * The campaign's dates, as epoch milliseconds, or null when none is running
 * (no `approvedOn`, or one that is not a real 'YYYY-MM-DD' day).
 *
 * - `approvedAt`  the banner goes up.
 * - `deadline`    Zoom drops the grants made before the update.
 * - `bannerUntil` the banner comes down.
 *
 * @param {{id: string, approvedOn: string|null}} [campaign]
 * @returns {{id: string, approvedAt: number, deadline: number, bannerUntil: number}|null}
 */
export function reconnectCampaignDates(campaign = RECONNECT_CAMPAIGN) {
  const approvedAt = parseDay(campaign?.approvedOn);
  if (approvedAt === null) return null;
  const deadline = approvedAt + GRANT_GRACE_DAYS * DAY_MS;
  return { id: campaign.id, approvedAt, deadline, bannerUntil: deadline + BANNER_TAIL_DAYS * DAY_MS };
}

/**
 * Whether the homepage shows the reconnect note at `now`: from the approval
 * day until BANNER_TAIL_DAYS after the deadline.
 *
 * @param {number} [now] - epoch milliseconds
 * @param {{id: string, approvedOn: string|null}} [campaign]
 * @returns {boolean}
 */
export function reconnectBannerActive(now = Date.now(), campaign = RECONNECT_CAMPAIGN) {
  const dates = reconnectCampaignDates(campaign);
  return dates !== null && now >= dates.approvedAt && now < dates.bannerUntil;
}
