// The timer's first web host, and its dev twin: (www.)timer(-dev).simple-tech.app.
//
// Its public pages also exist on the main site (ROOT_ORIGIN). From October 2026
// they all 301'd there, but Google stopped ranking them: the main site's copies
// do not rank, and this host's did. So the pages people searched for are served
// here again (SERVED_PAGES), each naming this host as its address, and the rest
// still 301 (docs/TOASTMUSTERS_PATHS.md, step 2, public pages). The main site
// keeps its own copies, which Bing and ChatGPT send people to. The app routes
// stay on this host too.
//
// The helpers live in their own module, like the Table Topics legacy-host helpers
// in worker/tabletopics.js, because index.js (the redirect) and auth.js (the
// sign-in callback) both need them and index.js already imports auth.js.

import { isTableTopicsPath } from './tabletopics.js';

const OLD_WEB_HOST_PATTERN = /^(www\.)?timer(-dev)?\.simple-tech\.app$/;

// The address the static pages, robots.txt and the sitemap are written with, on
// dev too (scripts/generate-sitemap.mjs, apps/web/index.html, apps/web/public).
const PAGE_ORIGIN = 'https://www.toastmusters.com';

// The public pages this host serves itself: the homepage and the seven guides
// Google sent people to here. Its sitemap lists these and nothing else. To bring
// a guide's redirect back, move its line to MOVED_PAGES. The homepage's needs more:
// a marked browser's / must reach the reconnect page uncached (docs/SEO.md, "Undo").
const SERVED_PAGES = new Set([
  '/',
  '/toastmasters-timer-role-guide',
  '/toastmasters-speech-types-and-timing',
  '/toastmasters-timing-chart',
  '/toastmasters-timer-script',
  '/table-topics-timer',
  '/toastmasters-speech-contest-timing-rules',
  '/toastmasters-timer-zoom-demo',
]);

// The public pages that move: every other page in apps/web/public/sitemap.xml,
// matched without a trailing slash (the same way routeAssets in index.js matches
// ROOT_TO_ZOOM_REWRITES). The "serves or moves every page the sitemap lists" test
// in routing.test.js fails when the sitemap gains a page that is in neither list.
// /tabletopics/* moves as well, as a prefix: see oldWebHostTarget.
const MOVED_PAGES = new Set([
  // The other guide and demo pages, apps/web/public/*.html
  '/how-to-use-zoom-for-toastmasters',
  '/toastmasters-zoom-timer-backgrounds',
  '/best-toastmasters-timer-apps',
  '/toastmasters-timer-demo',
  // The short tutorials, apps/web/public/tutorials.html
  '/tutorials',
  // Where everything is in the Zoom app's new look, apps/web/public/new-look.html
  '/new-look',
  // What Pro adds, apps/web/public/pro.html. Stays while this host is WEB_ORIGIN
  // (oldWebHostTarget); /pro/<code>, a club's join link, always stays.
  '/pro',
  // Who makes the app, apps/web/public/about.html. In the sitemap since
  // 2026-12-11; the committed sitemap.xml lagged, so this list did too.
  '/about',
  // The Zoom listing's pages, served from the Zoom app's public dir via
  // ROOT_TO_ZOOM_REWRITES. The listing's Privacy, Terms and Support URLs point here.
  '/privacy',
  '/support',
  '/terms-of-use',
  '/documentation',
]);

/**
 * Is this a request to an old web host that has a main site beside it?
 *
 * Not unless the request is https (`wrangler dev` rewrites the Host header to
 * the first configured route, so over http every local request would look like
 * the old host), ROOT_ORIGIN is set, and the hostname is an old web host. That
 * excludes the zoom.<domain> hosts and www.toastmusters.com itself.
 */
const isOldWebHost = (url, env) =>
  url.protocol === 'https:' && Boolean(env.ROOT_ORIGIN) && OLD_WEB_HOST_PATTERN.test(url.hostname);

/**
 * The ROOT_ORIGIN URL for a public page on the old web host, or null if the
 * request stays where it is.
 *
 * Null on every other host (isOldWebHost). A page that moves is one of
 * MOVED_PAGES or anything under /tabletopics. A page keeps its query, and lands
 * without a trailing slash; Table Topics paths land exactly as asked, because
 * its trailing slash is part of the page's address. Every other path, SERVED_PAGES
 * and the app routes above all, stays: it returns null.
 *
 * /pro also stays while this host is WEB_ORIGIN, as it is on dev: the Zoom app
 * opens it signed in (worker/auth-handoff.js), and the session cookie is this
 * host's.
 *
 * @param {URL} url
 * @param {{ROOT_ORIGIN?: string, WEB_ORIGIN?: string}} env
 * @returns {string|null}
 */
export function oldWebHostTarget(url, env) {
  if (!isOldWebHost(url, env)) return null;
  const tableTopics = isTableTopicsPath(url.pathname);
  const path = url.pathname.replace(/\/$/, '') || '/';
  if (!tableTopics && !MOVED_PAGES.has(path)) return null;
  if (path === '/pro' && url.origin === env.WEB_ORIGIN) return null;
  const target = new URL(tableTopics ? url.pathname : path, env.ROOT_ORIGIN);
  target.search = url.search;
  return target.toString();
}

// Where a page says what its address is: the canonical link, og:url and the
// structured data. Links in the body and the Zoom install link stay as written.
const ADDRESS_TAGS = /<link rel="canonical"[^>]*>|<meta property="og:url"[^>]*>|<script type="application\/ld\+json">[\s\S]*?<\/script>/g;

const SITEMAP_ENTRY = /\s*<url>[\s\S]*?<\/url>/g;

/** The text of a page, the sitemap or robots.txt as this host serves it, or null to leave it. */
function ownAddressRewrite(pathname, contentType) {
  // The sitemap lists only the pages served here: the others are the main site's.
  if (pathname === '/sitemap.xml') {
    return (text, origin) =>
      text.replace(SITEMAP_ENTRY, (entry) => {
        const loc = entry.match(/<loc>([^<]+)<\/loc>/)?.[1];
        return loc && SERVED_PAGES.has(new URL(loc).pathname) ? entry.replaceAll(PAGE_ORIGIN, origin) : '';
      });
  }
  if (pathname === '/robots.txt') {
    return (text, origin) => text.replaceAll(`${PAGE_ORIGIN}/sitemap.xml`, `${origin}/sitemap.xml`);
  }
  if (contentType.includes('text/html')) {
    return (text, origin) => text.replace(ADDRESS_TAGS, (tag) => tag.replaceAll(PAGE_ORIGIN, origin));
  }
  return null;
}

/**
 * An answer from the old web host, naming this host as the page's address.
 *
 * The files are the main site's and name it as canonical, which would tell
 * Google to drop the copy here. The web app's shell is index.html on every app
 * route, so those point at this host's homepage too. The Zoom app under /zoom is
 * noindex and left alone, and so is every answer on any other host.
 *
 * @param {Response} response
 * @param {URL} url
 * @param {{ROOT_ORIGIN?: string}} env
 * @returns {Promise<Response>}
 */
export async function withOwnAddress(response, url, env) {
  if (!isOldWebHost(url, env) || response.status !== 200 || url.pathname.startsWith('/zoom')) return response;
  const rewrite = ownAddressRewrite(url.pathname, response.headers.get('content-type') || '');
  if (!rewrite) return response;

  const headers = new Headers(response.headers);
  // Both describe the file as stored, as in fetchZoomShell (index.js).
  headers.delete('content-length');
  headers.delete('etag');
  return new Response(rewrite(await response.text(), url.origin), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
