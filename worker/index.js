import { handleZoomWebhook } from './zoom-webhook.js';
import { handleStats } from './stats.js';
import { handleZoomSession } from './session.js';
import { handleZoomContact, captureInstallContact } from './contact.js';
import { handleEmailUpdates } from './email-updates.js';
import { EMAIL_UPDATES_ENDPOINT } from '../packages/shared/emailUpdates.js';
import { handleFirstOpen } from './seen.js';
import { installLandingRedirect, reconnectDismissal, reconnectRedirect } from './reconnect.js';
import { handleProfile } from './profile.js';
import { handleSettingsMove, settingsMoveMarker } from './settings-move.js';
import { SETTINGS_MOVE_ENDPOINT } from '../packages/shared/settingsMove.js';
import { handleAsset } from './assets.js';
import { handleMe } from './me.js';
import { handlePromotion } from './promotion.js';
import { handleAuthStart, handleOAuthCallback, handleLogout, zoomAuthorizeUrl } from './auth.js';
import { HANDOFF_PATH, handleHandoff } from './auth-handoff.js';
import { PASSPORT_URL, PATRON_URL, ZOOM_MARKETPLACE_LISTING_URL } from '../packages/shared/appLinks.js';
import { isLegacyTableTopicsHost, isTableTopicsPath, legacyTableTopicsTarget, serveTableTopics } from './tabletopics.js';
import { MATCH_PATH, handleThemeMatch } from './tabletopics-match.js';
import { AGENDA_IMPORT_PATH, handleAgendaImport } from './agenda-import.js';
import { ROLES_IMPORT_PATH, handleRolesImport } from './roles-import.js';
import { oldWebHostTarget } from './old-web-host.js';
import { withByteRange, withoutRange } from './byte-range.js';
import { publicUrl } from './edge-http.js';
import { handleBilling } from './billing.js';
import { handleClub } from './club.js';
import { handleClubAsset } from './club-assets.js';
import { handleSharedReport } from './club-share.js';
import { handleStripeWebhook } from './stripe-webhook.js';
import { handlePolls, handleVotePage } from './polls.js';
import { handleAnalyticsRelay, isAnalyticsRelayPath } from './analytics-relay.js';
import { RESEND_WEBHOOK_PATH, handleResendWebhook } from './resend-webhook.js';
import { UNSUBSCRIBE_PATH, handleUnsubscribe } from './unsubscribe.js';

// The Durable Object class must be exported from the entry point to be bound.
export { PollRoom } from './poll-room.js';

// The Durable Object class behind the CLUB_PLACES binding (wrangler.jsonc). The
// runtime finds a Durable Object class among the entry point's exports.
export { ClubPlaces } from './club-places.js';

// Content-Security-Policy for the marketing + web app (root). Mirrors the
// "/(.*)" rule from the old vercel.json.
const ROOT_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://e.simple-tech.app https://*.posthog.com https://us-assets.i.posthog.com https://www.youtube.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self' https://e.simple-tech.app https://*.posthog.com https://us.i.posthog.com https://us-assets.i.posthog.com; frame-src 'self' https://www.youtube.com; frame-ancestors 'self'; base-uri 'self'; form-action 'self'";

// CSP for the Zoom app. Mirrors the "/zoom/(.*)" rule from vercel.json
// (allows the Zoom Apps SDK + zoom.us frames/connections).
const ZOOM_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://e.simple-tech.app https://appssdk.zoom.us https://*.posthog.com https://us-assets.i.posthog.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self' https://e.simple-tech.app https://appssdk.zoom.us https://*.zoom.us https://*.posthog.com https://us.i.posthog.com https://us-assets.i.posthog.com; frame-src 'self' https://*.zoom.us;";

// Clean URLs served at the root that map to files living under /zoom/.
// html_handling can't cross directories (it only appends ".html" at the same
// path), so these mirror the explicit rewrites from vercel.json. Each target is
// the file's clean URL: html_handling resolves /zoom/privacy to
// /zoom/privacy.html itself, and answers the .html name with a redirect
// (see fetchAsset).
const ROOT_TO_ZOOM_REWRITES = {
  '/privacy': '/zoom/privacy',
  '/support': '/zoom/support',
  '/terms-of-use': '/zoom/terms-of-use',
  '/documentation': '/zoom/documentation',
};

// The pages the Worker fetches by name, as clean URLs (see fetchAsset):
// index.html, zoom/index.html and 404.html.
const SPA_SHELL_PATH = '/';
const ZOOM_SHELL_ASSET_PATH = '/zoom/';
const NOT_FOUND_PAGE_PATH = '/404';

// Vite's output directories. Every file in them carries a content hash in its
// name, so a cached copy can never be stale. On the zoom.<domain> host the
// Zoom app's /zoom/assets/ is also reachable as /assets/.
const HASHED_BUNDLE_PREFIXES = ['/assets/', '/zoom/assets/'];

// Apex hosts that must 301 to their www counterpart. Serving identical content
// on two hosts splits link equity and leaves the canonical tag as the only
// signal to search engines; a redirect makes www the single indexable origin.
// The timer host under both the old and the new domain (docs/DOMAIN_MIGRATION.md)
// canonicalizes to its *own* www host. On the old simple-tech.app host the
// cross-domain redirect of its public pages (step 2c in fetch, worker/old-web-host.js)
// runs first, so the bare host's public pages reach the main site in one hop;
// only its app paths come through here to the old www host. The bare
// toastmusters.com root is parked here for now too.
const APEX_HOST_PATTERN = /^(timer(-dev)?\.(simple-tech\.app|toastmusters\.com)|toastmusters\.com)$/;

// The toastmusters.com subdomain the timer used to live on. With ROOT_ORIGIN
// set, each of its URLs 301s to the same page on the main site in one hop
// (the web timer's old /app becomes /timer/app). zoom.timer.toastmusters.com
// is not on this list: it may become the Zoom app's home when the Zoom app
// moves, and a cached 301 would get in the way. Nor are the simple-tech.app
// hosts: only their public pages move (step 2c, worker/old-web-host.js); their
// app routes stay until the WEB_ORIGIN move (docs/TOASTMUSTERS_PATHS.md, step 2).
const LEGACY_TIMER_HOST_PATTERN = /^(www\.)?timer\.toastmusters\.com$/;

/** The main-site URL for a request to the old timer.toastmusters.com host. */
export function legacyTimerTarget(url, rootOrigin) {
  let { pathname, search } = url;
  if (pathname === '/app' || pathname === '/app/') {
    pathname = '/timer/app';
  } else if (pathname === '/web') {
    pathname = '/timer/app';
    search = '';
  }
  // Set as a path, never resolved as a reference: a request for
  // //evil.test/x has the pathname "//evil.test/x", and
  // new URL("//evil.test/x", rootOrigin) is https://evil.test/x.
  const target = new URL(rootOrigin);
  target.pathname = pathname;
  target.search = search;
  return target.toString();
}

// Paths the root SPA (apps/web) owns via react-router. Anything else that
// misses the asset lookup is a genuine 404 — serving index.html with HTTP 200
// for unknown URLs creates soft 404s that waste crawl budget.
const SPA_ROUTES = new Set([
  '/',
  '/timer/app',
  '/oauth/redirect',
  '/billing/success',
  '/billing/cancel',
  '/account',
  // The officer's console and the page that spends a mailed admin link. Both
  // are browser-only: an officer reviewing their roster is not in a meeting,
  // and a magic link cannot open inside the Zoom sidebar.
  '/club/admin',
  '/club/manage',
  // The page for users whose Zoom approval lapsed (GitHub issue #96). Linked
  // from the homepage's "Already use the Zoom app? Reconnect it" line, and
  // where a browser that added the app before is sent from a bare /.
  '/reconnect',
]);

// Root SPA routes whose tail is data rather than a page: /pro/<code> is the
// officer's shareable activation link, so the set of valid paths is the set of
// club codes and cannot be enumerated here.
const SPA_ROUTE_PREFIXES = ['/pro/'];

/**
 * Zoom sends `x-zoom-app-context` on the document request when it opens an app
 * inside the client; an ordinary browser never does. That header is the only
 * thing separating "the Zoom client opened us" from "someone has this URL in a
 * tab", and the app needs the distinction: a config() failure means *lost
 * authorization* in the first case and *not in Zoom at all* in the second.
 * Exported for testing.
 */
export function zoomLaunchContext(request) {
  return request.headers.get('x-zoom-app-context') ? 'client' : 'browser';
}

// The stamped install link lands inside an attribute: the `&` between its
// query parameters, or a quote, must not end the attribute early.
const escapeAttribute = (value) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// Paths that resolve to the Zoom SPA shell by name rather than by falling
// through. They need naming because the asset store answers them directly —
// html_handling turns "/zoom/" into "/zoom/index.html" before the SPA fallback
// below is ever reached, which would serve the shell without a launch marker.
const ZOOM_SHELL_PATHS = new Set(['/zoom', '/zoom/index.html']);

// robots.txt for the zoom.<domain> host. The Zoom app is noindex, so the whole
// subdomain is disallowed rather than falling through to the SPA shell (which
// would return HTML for /robots.txt).
const ZOOM_ROBOTS_TXT = 'User-agent: *\nDisallow: /\n';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    const host = request.headers.get('host') || '';

    // 1. Dynamic API route: Zoom webhook (was api/zoom/webhook.js on Vercel).
    //    Runs before the www redirect so Zoom's webhook POSTs are never
    //    redirected (a 301 would drop the request body).
    if (pathname === '/api/zoom/webhook') {
      return handleZoomWebhook(request, env, ctx);
    }

    // Usage stats for the landing page (edge-cached PostHog query).
    if (pathname === '/api/stats') {
      return handleStats(request, env, ctx);
    }

    // Zoom identity. Runs before the www redirect for the same reason the
    // webhook does: a 301 would drop the POST body carrying the app context.
    // It also has to stay ahead of host routing so the zoom.<domain> host can
    // reach it without being rewritten into /zoom/*.
    if (pathname === '/api/zoom/session') {
      return handleZoomSession(request, env, ctx);
    }

    // The Zoom app's in-client authorization code, spent to save the user's
    // Zoom email and name. Placed with the identity endpoint for the same
    // reasons: a POST body, and reachable from the zoom.<domain> host.
    if (pathname === '/api/zoom/contact') {
      return handleZoomContact(request, env);
    }

    // The user's answer to "Email me about new features?" in the Zoom app
    // (worker/email-updates.js). Placed as the two above, for the same reasons.
    if (pathname === EMAIL_UPDATES_ENDPOINT) {
      return handleEmailUpdates(request, env);
    }

    // Whether this Zoom account is new to the timer, asked only on a device's
    // first open (worker/seen.js). Off the session path, so sign-in never
    // waits on it; with the identity endpoint for the zoom.<domain> host.
    if (pathname === '/api/zoom/first-open') {
      return handleFirstOpen(request, env, ctx);
    }

    // Cross-device settings. Ahead of the redirect for the same body-dropping
    // reason as above, and ahead of host routing so the Zoom app can reach it.
    if (pathname === '/api/profile') {
      return handleProfile(request, env);
    }

    // The copy of a user's settings that moves with the Zoom app from its old
    // address to its new one (worker/settings-move.js). Placed with the
    // profile for the same two reasons.
    if (pathname === SETTINGS_MOVE_ENDPOINT) {
      return handleSettingsMove(request, env, url);
    }

    // Custom card artwork. Same placement rationale as the two above.
    if (pathname.startsWith('/api/assets/')) {
      return handleAsset(request, url, env);
    }

    // The club's logo, served to anyone. Ahead of host routing so the Zoom app
    // can reach it from the zoom.<domain> host, and ahead of the www redirect
    // so the badge compositor is never asked to follow a 301 mid-frame. This is
    // the one asset route with no session at all: its readers are a guest's
    // compositor and a crawler fetching a shared report's preview.
    if (pathname.startsWith('/api/club-assets/')) {
      return handleClubAsset(request, url, env);
    }

    // Club activation and the daily club refresh. Ahead of the www redirect
    // like every other POST, and ahead of host routing so the Zoom app can
    // reach it from the zoom.<domain> host. The doors into a club (activate,
    // create, the admin link) sit behind the pro flag; the refresh never does.
    if (pathname === '/api/club' || pathname.startsWith('/api/club/')) {
      return handleClub(request, url, env, { ctx });
    }

    // Meeting polls. Ahead of the www redirect like every POST, and ahead of
    // host routing so the Zoom app reaches it from the zoom.<domain> host.
    if (pathname === '/api/polls' || pathname.startsWith('/api/polls/')) {
      return handlePolls(request, url, env, ctx);
    }

    // AI agenda import (Pro, #111): a pasted agenda no format matched, or an
    // uploaded photo or document. Ahead of the www redirect like every POST,
    // and ahead of host routing so the Zoom app reaches it from zoom.<domain>.
    if (pathname === AGENDA_IMPORT_PATH) {
      return handleAgendaImport(request, env, ctx);
    }

    // Bulk edit roles read by AI (Pro, #241): a text the user asked the AI to
    // read, or an uploaded photo or document. Placed as the agenda import is,
    // for the same reasons.
    if (pathname === ROLES_IMPORT_PATH) {
      return handleRolesImport(request, env, ctx);
    }

    // The Zoom app's analytics, passed on to PostHog (#195). On the app's own
    // origin because Zoom for Windows blocks page requests to any other host
    // that is not on the app's Domain Allow List. Ahead of the www redirect
    // like every POST, and ahead of host routing for the zoom.<domain> host.
    if (isAnalyticsRelayPath(pathname)) {
      return handleAnalyticsRelay(request, url, ctx);
    }

    // Identity + entitlement re-check (polled after a purchase). The web app's
    // identity call adds ?flags=1 for the release flags; the polls do not.
    if (pathname === '/api/me') {
      return handleMe(request, env, ctx);
    }

    // The launch offer and how to buy, for the static Pro page (pro.html).
    if (pathname === '/api/promotion') {
      return handlePromotion(request, env, ctx);
    }

    // Stripe Checkout / Billing Portal. Ahead of the redirect like every POST.
    if (pathname.startsWith('/api/billing/')) {
      return handleBilling(request, url, env, { ctx });
    }

    // Stripe webhook: a 301 would drop the signed body, exactly like Zoom's.
    if (pathname === '/api/stripe/webhook') {
      return handleStripeWebhook(request, env, { ctx });
    }

    // Resend's bounces and spam reports (worker/resend-webhook.js), signed too.
    if (pathname === RESEND_WEBHOOK_PATH) {
      return handleResendWebhook(request, env, { ctx });
    }

    // The unsubscribe link in announcement email (worker/unsubscribe.js). A
    // Worker-rendered page, ahead of every redirect like the POSTs above: a
    // mail client's one-click unsubscribe (RFC 8058) is a POST to this exact
    // URL, and a redirect would drop it.
    if (pathname === UNSUBSCRIBE_PATH) {
      return withSecurityHeaders(await handleUnsubscribe(request, url, env, { ctx }), request, url);
    }

    // Sign in with Zoom (web). The callback shares /oauth/redirect with the
    // Marketplace install flow: only a request carrying a state we signed is a
    // sign-in; everything else falls through to the SPA's install-success page.
    // None of the three sits behind a release flag (worker/auth.js).
    if (pathname === '/api/auth/zoom/start') {
      return handleAuthStart(request, url, env, { ctx });
    }
    if (pathname === '/api/auth/logout') {
      return handleLogout(request);
    }
    // The Zoom app's signed-in link to the website (worker/auth-handoff.js):
    // POST mints it with the app's bearer, GET spends it in the browser. Ahead
    // of the apex and www redirects, so a link opened on the allow-listed apex
    // is moved to WEB_ORIGIN by the handler itself, token untouched.
    if (pathname === HANDOFF_PATH) {
      return handleHandoff(request, url, env, { ctx });
    }
    if (pathname === '/oauth/redirect' && url.searchParams.has('state')) {
      const signedIn = await handleOAuthCallback(request, url, env, { ctx });
      if (signedIn) return signedIn;
    }
    // A Marketplace install or re-add: no state of ours, just Zoom's code. The
    // code is spent in the background only to learn the user's contact details
    // (worker/contact.js), from this original URL. No session is minted from
    // it, and it is not flagged. Then the browser is marked as one that has
    // approved the app, and sent to a clean URL that says whether it had been
    // here before (worker/reconnect.js). Ahead of every other redirect, so the
    // origin sent back to Zoom is the one the code was issued for.
    if (pathname === '/oauth/redirect' && url.searchParams.has('code') && !url.searchParams.has('state')) {
      ctx.waitUntil(
        captureInstallContact(env, url).catch((error) =>
          console.error('Install contact capture error:', error?.message || error))
      );
      const landing = installLandingRedirect(request, url);
      if (landing) return landing;
    }

    // The address this request has on the public web, which the redirects below
    // (2a to 2d) build on: the https URL itself, the https twin of a plain-http
    // request that came through Cloudflare's edge, or null for `wrangler dev`
    // traffic, which none of them touch (worker/edge-http.js, #149). So an old
    // host answers plain http with the same single hop as https.
    const site = publicUrl(request, url);

    // 2a. The old toastmusters.com timer hosts move to the main site. After
    //     every API route above (a 301 would drop a POST body) and before the
    //     apex rule below, so timer.toastmusters.com takes one hop, not two.
    //     Not for wrangler dev traffic, for the same reason as the apex rule.
    if (site && env.ROOT_ORIGIN && LEGACY_TIMER_HOST_PATTERN.test(url.hostname)) {
      return Response.redirect(legacyTimerTarget(url, env.ROOT_ORIGIN), 301);
    }

    // 2b. The old tabletopics.toastmusters.com hosts (and the dev twin) move to
    //     /tabletopics on the main site, same rule and same reason as above.
    if (site && env.ROOT_ORIGIN && isLegacyTableTopicsHost(url.hostname)) {
      return Response.redirect(legacyTableTopicsTarget(url, env.ROOT_ORIGIN), 301);
    }

    // 2c-pre. "Go to the homepage" on the reconnect page (/?home) from a marked
    //     browser: remember the choice, so its bare / is the homepage again
    //     (worker/reconnect.js). Ahead of 2c, which would otherwise move /?home
    //     to the main site, where this host-only cookie cannot be written.
    const dismissal = reconnectDismissal(request, url);
    if (dismissal) return dismissal;

    // 2c. The old web host's public pages move to the main site (#98). Only the
    //     public pages: sign-in, Stripe and the Zoom install all come back to
    //     WEB_ORIGIN on this host, so its app routes keep being served. After
    //     every API route above (a 301 would drop a POST body) and before the
    //     apex rule, so the bare timer.simple-tech.app/ takes one hop, not two.
    //     The helper holds the https and ROOT_ORIGIN guards, and gets the
    //     https address, so plain http moves in the same one hop. Built by hand
    //     because Response.redirect() cannot carry Cache-Control, and without
    //     one Chromium keeps a 301 until the user clears the cache. A day
    //     still reads as a permanent move to Google, and lets a rollback reach
    //     every browser within a day.
    //
    //     One exception: a marked browser's bare / stays for the reconnect page
    //     (4a). WEB_ORIGIN's root is where Zoom drops a user whose approval
    //     lapsed, and the mark is host-only, so the main site could not read it.
    //     For the same reason the bare / 301 is never cached: its answer
    //     depends on the cookie, and a browser that cached it before it was
    //     marked would skip the reconnect page.
    const moved = !site || reconnectRedirect(request, url) ? null : oldWebHostTarget(site, env);
    if (moved) {
      const bareRoot = url.pathname === '/' && !url.search;
      return new Response(null, {
        status: 301,
        headers: { Location: moved, 'Cache-Control': bareRoot ? 'no-store' : 'public, max-age=86400' },
      });
    }

    // 2. Canonical host: apex -> www (301). The zoom.<domain> host is a
    //    separate app and is left alone.
    //
    //    The `site` check is what keeps local development working. `wrangler
    //    dev` rewrites BOTH the request URL and the Host header to the first
    //    configured route (timer.simple-tech.app), so a host-only check would
    //    bounce every localhost request to production. Local dev is served
    //    over plain http without Cloudflare's CF-Visitor header, so `site` is
    //    null for it; deployed plain http has the header and lands on https
    //    www in one hop.
    if (site && APEX_HOST_PATTERN.test(url.hostname)) {
      site.hostname = `www.${site.hostname}`;
      return Response.redirect(site.toString(), 301);
    }

    // 2d. Every other plain-http request that came through the edge moves to
    //     its https address: same host, path and query (#149). The edge-level
    //     "Always Use HTTPS" would do the same, but as a second hop in front of
    //     the redirects above. Not on the zoom.<domain> hosts: the Zoom client
    //     only loads them over https, and a change to the Zoom app's hosts is
    //     its own decision (#81).
    if (site && site !== url && !host.startsWith('zoom.')) {
      return Response.redirect(site.toString(), 301);
    }

    // 3. robots.txt on the zoom.<domain> host. Without this the host-based
    //    routing below would answer with the Zoom SPA shell (HTML).
    if (pathname === '/robots.txt' && host.startsWith('zoom.')) {
      return new Response(ZOOM_ROBOTS_TXT, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    // 3a. Table Topics lives at /tabletopics, in this Worker's own assets (the
    //     build copies apps/table-topics/dist into dist/). It has its own 404
    //     page, CSP and cache headers, so it never reaches the timer's SPA
    //     fallback or security headers below. Not on the zoom.<domain> host,
    //     which is the Zoom app.
    if (!host.startsWith('zoom.') && isTableTopicsPath(pathname)) {
      // Its one dynamic route: rank the question bank against a theme (#166).
      if (pathname === MATCH_PATH) return handleThemeMatch(request, env, ctx);
      return serveTableTopics(request, env, url);
    }

    // 3b. A shared meeting report. Worker-rendered HTML rather than an SPA
    //     route, because a link-preview crawler does not run JavaScript: the
    //     OG tags have to be in the bytes this returns. Placed after the apex
    //     redirect so a pasted link canonicalizes to www first, and before the
    //     asset lookup so /r/<token> never falls through to the shell.
    if (pathname.startsWith('/r/')) {
      return withSecurityHeaders(await handleSharedReport(request, url, env), request, url);
    }

    // 3c. The backup voting link for a meeting poll. Worker-rendered like /r/,
    //     so a phone never loads the web bundle to vote, and an unknown id is a
    //     real 404 rather than the shell.
    if (pathname.startsWith('/vote/')) {
      return withSecurityHeaders(await handleVotePage(request, url, env), request, url);
    }

    // 4. The web timer lives at /timer/app. /app (its old path) moves
    //    permanently, keeping the query so a Table Topics deep link still opens
    //    its question; /web, an older alias, goes straight there in one hop.
    //    /timer itself is held for a timer landing page should / ever become a
    //    suite home, so for now it points at the landing page with a 302,
    //    which browsers do not cache. Return early — Response.redirect()
    //    responses are immutable.
    if (pathname === '/app' || pathname === '/app/' || pathname === '/web') {
      const target = new URL(`/timer/app${pathname === '/web' ? '' : url.search}`, url.origin);
      return Response.redirect(target.toString(), pathname === '/web' ? 302 : 301);
    }
    if (pathname === '/timer' || pathname === '/timer/') {
      return Response.redirect(new URL('/', url.origin).toString(), 302);
    }

    // 4a. A browser that has added the app before (the tt_approved mark set on
    //     the install landing above) and opens a bare / goes to the reconnect
    //     page: that is where Zoom drops a user whose approval lapsed. Any query
    //     string, the zoom.<domain> host and unmarked browsers fall through to
    //     the homepage (worker/reconnect.js). Step 2c leaves a marked bare / on
    //     the old web host for this check. After the apex redirect, so a bare
    //     apex visit canonicalizes to www first, and before the asset lookup, so
    //     no cached homepage answers ahead of it.
    const reconnect = reconnectRedirect(request, url);
    if (reconnect) return reconnect;

    // 4b. "Add to Zoom" from the static pages, which cannot know which Zoom app
    //     this deployment installs. Straight to Zoom's install screen for the
    //     deployment's app; to the Marketplace listing when it has no install
    //     link configured. Not a page: noindex, never cached.
    if (pathname === '/add-to-zoom') {
      const target = zoomAuthorizeUrl(env)?.toString() ?? ZOOM_MARKETPLACE_LISTING_URL;
      return new Response(null, {
        status: 302,
        headers: { Location: target, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
      });
    }

    // 4c. "Buy me a coffee" from the Zoom app (#160). zoomSdk.openUrl only
    //     opens allow-listed domains, and buymeacoffee.com is not one, so the
    //     app opens this path and it sends the browser on. A 302, so browsers
    //     don't cache it and the target can change. Not on the zoom.<domain>
    //     host, where every path is the sidebar app.
    if ((pathname === '/coffee' || pathname === '/coffee/') && !host.startsWith('zoom.')) {
      return new Response(null, {
        status: 302,
        headers: { Location: PATRON_URL, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
      });
    }

    // 4d. A short address for Speaker Passport, the suite's product on its own
    //     host. The same rules as /coffee. `from=timer` is the value the
    //     passport counts visits from this site by.
    if ((pathname === '/passport' || pathname === '/passport/') && !host.startsWith('zoom.')) {
      return new Response(null, {
        status: 302,
        headers: { Location: `${PASSPORT_URL}/?from=timer`, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
      });
    }

    // 5. Serve the right asset (host-based routing + SPA fallback), then
    //    attach security headers.
    const response = await routeAssets(request, env, url);
    return withSecurityHeaders(response, request, url);
  },
};

/**
 * Resolve a request to a static asset response.
 *
 * Handles:
 *  - host-based routing: zoom.<domain> serves the Zoom app (was middleware.js)
 *  - direct asset hits (incl. clean URLs via html_handling)
 *  - SPA fallback for two independent SPAs (web at /, zoom under /zoom)
 */
async function routeAssets(request, env, url) {
  const { pathname } = url;
  const host = request.headers.get('host') || '';

  // --- Host-based routing: zoom.<domain> -> /zoom/* (mirrors middleware.js) ---
  if (host.startsWith('zoom.') && !pathname.startsWith('/zoom/')) {
    if (pathname.startsWith('/assets/') || pathname.startsWith('/backgrounds/')) {
      return fetchAsset(env, url, '/zoom' + pathname);
    }
    // Root and any other path -> the Zoom app SPA shell.
    return fetchZoomShell(env, url, request);
  }

  // --- Root clean URLs that map to /zoom/*.html (mirrors vercel.json) ---
  const rewrite = ROOT_TO_ZOOM_REWRITES[pathname.replace(/\/$/, '')];
  if (rewrite) {
    return fetchAsset(env, url, rewrite);
  }

  // --- The Zoom shell reached by path, before the asset store answers it ---
  if (ZOOM_SHELL_PATHS.has(pathname.replace(/\/$/, '') || '/')) {
    return fetchZoomShell(env, url, request);
  }

  // --- Root SPA routes: none of them is a file, so the shell answers directly ---
  // Trying them in the asset store first only bought a 404 that Cloudflare
  // counts as an asset cache miss, and a round trip. "/" is the exception: it
  // is index.html itself, and the direct lookup below can answer a browser's
  // revalidation with a 304.
  const spaPath = pathname.replace(/\/$/, '') || '/';
  if (spaPath !== '/' && isSpaRoute(spaPath, pathname)) {
    return fetchAsset(env, url, SPA_SHELL_PATH);
  }

  // --- Direct asset (also resolves clean URLs like /privacy -> /privacy.html) ---
  // The asset store ignores Range, so the Worker answers a video's range
  // itself, from the whole file (worker/byte-range.js): Chromium cannot seek
  // a video that comes back whole.
  const assetResponse = await env.ASSETS.fetch(withoutRange(request));
  if (assetResponse.status !== 404) {
    return withByteRange(request, assetResponse, () => env.ASSETS.fetch(withoutRange(request)));
  }

  // --- SPA fallback: two separate apps share this Worker ---
  // The Zoom app is noindex and Zoom deep-links into it, so its fallback stays
  // permissive. Except for a bundle: a chunk a deploy removed is a 404, not
  // the shell. A 200 there would be HTML under a script's name, and
  // withSecurityHeaders marks every 200 under /zoom/assets/ immutable.
  if (pathname.startsWith('/zoom') && !isHashedBundlePath(pathname)) {
    return fetchZoomShell(env, url, request);
  }

  // The root SPA only owns the routes declared in App.jsx. Serve the shell for
  // those; everything else is a real 404 so crawlers stop treating unknown
  // URLs as valid pages.
  if (isSpaRoute(spaPath, pathname)) {
    return fetchAsset(env, url, SPA_SHELL_PATH);
  }

  const notFound = await fetchAsset(env, url, NOT_FOUND_PAGE_PATH);
  return new Response(notFound.body, {
    status: 404,
    statusText: 'Not Found',
    headers: notFound.headers,
  });
}

/** Is this path in one of Vite's content-hashed output directories? */
function isHashedBundlePath(pathname) {
  return HASHED_BUNDLE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/** Does the root SPA (apps/web) own this path? */
function isSpaRoute(spaPath, pathname) {
  return SPA_ROUTES.has(spaPath) || SPA_ROUTE_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * Fetch a specific asset path from the ASSETS binding.
 *
 * Ask for the clean URL ("/", "/zoom/", "/404"), never the ".html" file name:
 * html_handling answers "/index.html" with a 307 to "/", which this fetch then
 * follows. That hop is a second asset request, and Cloudflare counts it as an
 * asset cache miss because a redirect never reads the cache.
 */
function fetchAsset(env, url, assetPath) {
  return env.ASSETS.fetch(new Request(new URL(assetPath, url.origin), { method: 'GET' }));
}

/**
 * Serve the Zoom SPA shell with the launch context stamped into its <head>, so
 * the app knows on first paint whether it is running inside the Zoom client —
 * and, when the Worker is configured for OAuth, the "add the app" link for the
 * Zoom app this deployment belongs to. The bundle's build-time link names one
 * app for every deployment, which is how the dev host sent its guests through
 * the production install.
 *
 * The marker is per-request, so the shell must not be cached: a stored
 * `content="client"` served to a browser would hide the reconnect notice, and a
 * stored `content="browser"` served in-client would show it to a working user.
 * The shell is ~1KB and only references hashed assets, so no-store costs
 * nothing worth keeping.
 */
async function fetchZoomShell(env, url, request) {
  const response = await fetchAsset(env, url, ZOOM_SHELL_ASSET_PATH);
  if (!response.ok) return response;

  const html = await response.text();
  const installUrl = zoomAuthorizeUrl(env);
  const marker =
    `<meta name="zoom-launch" content="${zoomLaunchContext(request)}">` +
    (installUrl ? `<meta name="zoom-install-url" content="${escapeAttribute(installUrl.toString())}">` : '') +
    // Whether this address saves the user's settings for the move to the new
    // one, or restores them (worker/settings-move.js).
    settingsMoveMarker(url, env);
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  // Both describe the asset as stored, and the injected marker has just made
  // them wrong: a stale content-length can truncate the body, and a stale etag
  // could hand a revalidating client a 304 for a shell it never received.
  headers.delete('content-length');
  headers.delete('etag');

  return new Response(html.replace('<head>', `<head>${marker}`), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Attach security headers (was the `headers` block in vercel.json).
 *
 * CSP is chosen by whether we're serving Zoom content — either the zoom
 * subdomain or a /zoom path — so the Zoom app always gets the SDK-friendly CSP,
 * even when served at the subdomain root.
 */
function withSecurityHeaders(response, request, url) {
  const host = request.headers.get('host') || '';
  const isZoom = host.startsWith('zoom.') || url.pathname.startsWith('/zoom');

  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', isZoom ? ZOOM_CSP : ROOT_CSP);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubdomains');

  // The OAuth callback is a machine endpoint, not a page. robots.txt disallows
  // crawling it; this also keeps the URL itself out of the index.
  if (url.pathname.startsWith('/oauth/')) {
    headers.set('X-Robots-Tag', 'noindex, nofollow');
  }

  // The reconnect page speaks to people whose Zoom approval lapsed. It is a
  // way back for existing users, not something a search result should offer
  // a stranger.
  if (url.pathname === '/reconnect' || url.pathname === '/reconnect/') {
    headers.set('X-Robots-Tag', 'noindex');
  }

  // Deep links like /timer/app?role=…&name=… (one per Table Topics question)
  // are app state, not pages. Keep them out of the index; bare /timer/app is
  // unaffected.
  if (url.pathname === '/timer/app' && url.search) {
    headers.set('X-Robots-Tag', 'noindex');
  }

  // Immutable caching for background images (was /zoom/backgrounds/(.*)).
  const isBackground =
    url.pathname.startsWith('/zoom/backgrounds/') ||
    (host.startsWith('zoom.') && url.pathname.startsWith('/backgrounds/'));
  if (isBackground) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  }

  // Immutable caching for Vite's content-hashed bundles. The asset store sends
  // "max-age=0, must-revalidate", so a browser asked again for every chunk on
  // every load. Only for a real answer: a missing chunk's 404 must stay
  // uncached, and routeAssets never answers a missing chunk with a page.
  if (isHashedBundlePath(url.pathname) && (response.status === 200 || response.status === 304)) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
