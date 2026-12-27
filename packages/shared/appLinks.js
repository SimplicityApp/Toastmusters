/**
 * External links that more than one component needs.
 */

/**
 * The Zoom App Marketplace listing page, where the "Reviews" section lives.
 * Not the /zoomapp/<id>/context/... deeplink, which launches the app in a meeting.
 */
export const ZOOM_MARKETPLACE_REVIEW_URL =
  'https://marketplace.zoom.us/apps/sWHvcm4YShyr6SXQQI8DFw';

/**
 * The same listing as the place to learn about the app before adding it: the
 * small "See it on the Zoom Marketplace" link beside every "Add to Zoom", and
 * where /add-to-zoom falls back to when a deployment has no install link.
 */
export const ZOOM_MARKETPLACE_LISTING_URL = ZOOM_MARKETPLACE_REVIEW_URL;

/**
 * Canonical entry point of the web timer: the "Time this" deep-link target,
 * and the Zoom app's "use the browser timer" fallback. The Zoom app opens it
 * with zoomSdk.openUrl on the allow-listed apex host (zoomOpenableUrl below).
 */
export const TIMER_APP_URL = 'https://www.toastmusters.com/timer/app';

/**
 * The short how-to videos (apps/web/public/tutorials.html). The Zoom app's
 * ⋯ menu opens it with zoomSdk.openUrl, on the apex host like TIMER_APP_URL.
 */
export const TUTORIALS_URL = 'https://www.toastmusters.com/tutorials';

/** What Pro is, feature by feature (apps/web/public/pro.html); the Pro sheet links to it. */
export const PRO_URL = 'https://www.toastmusters.com/pro';

/**
 * The owner's Buy Me a Coffee page (#160): the "Buy me a coffee" link on the
 * website. A thank-you only: it unlocks nothing and gates nothing.
 */
export const PATRON_URL = 'https://buymeacoffee.com/shuhao';

/**
 * What the Zoom app opens for "Buy me a coffee". zoomSdk.openUrl only opens
 * domains on the Marketplace allow list, which has toastmusters.com but not
 * buymeacoffee.com, so the Worker's /coffee route 302s on to PATRON_URL.
 */
export const PATRON_REDIRECT_URL = 'https://www.toastmusters.com/coffee';

/**
 * The one toastmusters.com host on the Zoom app's Marketplace Domain Allow List
 * (added in the review submitted 2026-10). The list matches a host exactly: it
 * has toastmusters.com but not www.toastmusters.com, so in production every
 * www link stopped at Zoom's "Accessing Untrusted Web Site" page (2026-12-07).
 */
const ZOOM_ALLOW_LISTED_HOST = 'toastmusters.com';

/**
 * The URL the Zoom app hands to zoomSdk.openUrl: a www.toastmusters.com link
 * moves to the allow-listed apex, which the Worker 301s back to www with the
 * path and query kept. Any other URL comes back unchanged.
 *
 * @param {string} url - Absolute URL the app wants to open
 * @returns {string}
 */
export function zoomOpenableUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.hostname !== `www.${ZOOM_ALLOW_LISTED_HOST}`) return url;
  parsed.hostname = ZOOM_ALLOW_LISTED_HOST;
  return parsed.toString();
}

/**
 * Speaker Passport: a speaker's record of their speeches, to keep and share. A
 * separate product on its own host, not a path on www.toastmusters.com.
 */
export const PASSPORT_URL = 'https://passport.toastmusters.com';

/**
 * Every tool in the Toastmusters suite: a path on www.toastmusters.com, or a
 * host of its own (Speaker Passport). Footers and nav render from this list, so
 * a new tool is one entry here. URLs have no trailing slash and no query; link
 * to a tool with toolHref below.
 */
export const TOOLS = [
  {
    slug: 'timer',
    name: 'Toastmusters Timer',
    url: 'https://www.toastmusters.com',
    tagline: 'Green, yellow and red timing signals for every speech, in the browser or as a Zoom app.',
  },
  {
    slug: 'table-topics',
    name: 'Table Topics Generator',
    url: 'https://www.toastmusters.com/tabletopics',
    tagline: 'Fresh Table Topics questions for every meeting, with a one-click timer.',
  },
  {
    slug: 'speaker-passport',
    name: 'Speaker Passport',
    url: PASSPORT_URL,
    tagline: 'A record of your speeches to keep and share.',
  },
];

/**
 * The link to a suite tool from another one. Speaker Passport counts its visits
 * by `from`, and only the slugs `timer` and `table-topics`; the other tools get
 * no query.
 *
 * @param {{ slug: string, url: string }} tool - An entry of TOOLS
 * @param {'timer' | 'table-topics'} from - Slug of the tool the link is on
 * @returns {string}
 */
export function toolHref(tool, from) {
  return tool.slug === 'speaker-passport' ? `${tool.url}/?from=${from}` : `${tool.url}/`;
}

/**
 * Zoom's OAuth authorize endpoint. One host worldwide: a user's region changes
 * nothing here, and this app is registered on the global Marketplace only (the
 * China platform, zoom.com.cn, is a separate service with its own apps). The
 * Worker builds every install link from this, and the Zoom app accepts a
 * stamped link only if it is on this origin — both from here, so they cannot
 * disagree.
 */
export const ZOOM_AUTHORIZE_URL = 'https://zoom.us/oauth/authorize';

/**
 * OAuth client id of the production Zoom app, and the redirect URI registered
 * against it in the Marketplace. The redirect URI must match a registered
 * value byte for byte. It is production's WEB_ORIGIN plus /oauth/redirect
 * (worker/production-hosts.test.js checks that the two agree), the Marketplace
 * OAuth redirect URL since Zoom approved the toastmusters.com Home URL (#81).
 * The old www.timer.simple-tech.app/oauth/redirect stays on the allow list,
 * so install links already out there keep working.
 */
export const ZOOM_CLIENT_ID = 'DsFHK5sNQs2_VFyeQky2sg';
export const ZOOM_OAUTH_REDIRECT_URL = 'https://www.toastmusters.com/oauth/redirect';

/**
 * Where a user goes to add — or re-add — the Zoom app. Zoom drops an app's
 * authorization on its own (app updates, admin changes, token expiry), and the
 * only cure is walking this flow again, so both the landing page's "Add to
 * Zoom" button and the in-app reconnect notice point here. One constant so the
 * two cannot drift apart.
 */
export const ZOOM_INSTALL_URL =
  `${ZOOM_AUTHORIZE_URL}?response_type=code` +
  `&client_id=${ZOOM_CLIENT_ID}` +
  `&redirect_uri=${encodeURIComponent(ZOOM_OAUTH_REDIRECT_URL)}`;

/**
 * The deeplink that opens the Zoom app inside the user's Zoom client. A Zoom
 * app's id is its OAuth client id, so the link is built from the `client_id`
 * of the install URL the same build uses. "Add to Zoom" and "Open Zoom app"
 * then always name the same app: a dev build (whose install link carries the
 * dev client id) opens the dev app, not the production one.
 *
 * @param {string} [installUrl] - A Zoom authorize URL. Anything without a
 *   `client_id` (unset, or the Marketplace listing fallback) means production.
 * @returns {string}
 */
export function zoomAppDeeplink(installUrl) {
  let appId = ZOOM_CLIENT_ID;
  try {
    appId = new URL(installUrl).searchParams.get('client_id') || ZOOM_CLIENT_ID;
  } catch {
    // Not a URL; keep the production id.
  }
  return `https://marketplace.zoom.us/zoomapp/${encodeURIComponent(appId)}/context/meeting/target/launch/deeplink`;
}

/** Support page section explaining why Zoom drops an app's access. */
export const ZOOM_RECONNECT_HELP_URL =
  'https://www.toastmusters.com/support#lost-access';

/**
 * The user's own list of added apps in the Zoom App Marketplace
 * (Manage → Added Apps), where they can remove this app and add it again.
 *
 * The way out of a web sign-in that came back without the user-read
 * permission. "Sign in again" normally fixes that, because Zoom shows its
 * consent screen again when the requested permissions changed; but Zoom can
 * also quietly reuse the old grant and never ask. Removing the app here and
 * adding it back forces a fresh consent. Zoom documents this page only by its
 * menu path, not by URL, so check it still lands there when Zoom redesigns the
 * Marketplace.
 */
export const ZOOM_MANAGE_APPS_URL = 'https://marketplace.zoom.us/user/installed';

/**
 * Support page section explaining what the "see your account" permission
 * shows us, why "Sign in with Zoom" needs it, and how to grant it. Linked as
 * "Why does Zoom ask?" from the scope-not-granted sign-in notice, for users who
 * declined on purpose and want to know before they allow it. Same host as
 * ZOOM_RECONNECT_HELP_URL, so the two always move together.
 */
export const ZOOM_SIGNIN_PERMISSION_HELP_URL =
  'https://www.toastmusters.com/support#zoom-permission';
