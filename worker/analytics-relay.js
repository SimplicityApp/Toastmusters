/**
 * PostHog, reached through this Worker's own origin (#195).
 *
 * Zoom for Windows answers every request an app's page makes to a host that is
 * not on the app's Domain Allow List with its own "403 Blocked"; Zoom for Mac
 * does not check page requests at all. The analytics host was not on the list,
 * so from August to December 2026 a Windows user sent nothing but the odd
 * unload beacon, and nobody saw it from a Mac. The app's own host is the one
 * host Zoom has to allow for the app to load, so the Zoom app sends its
 * analytics here (apps/zoom-app/src/utils/posthog.js) and this passes them on.
 *
 * The routing is PostHog's reverse-proxy guide
 * (posthog.com/docs/advanced/proxy/cloudflare): the SDK's scripts and its
 * remote config come from the asset host, everything else goes to the API.
 */

import { ANALYTICS_RELAY_PATH } from '../packages/shared/analyticsRelay.js';

const API_ORIGIN = 'https://us.i.posthog.com';
const ASSET_ORIGIN = 'https://us-assets.i.posthog.com';

// What the browser SDK uses: GET for scripts and config, POST for events,
// flags and the unload beacon.
const RELAYED_METHODS = new Set(['GET', 'HEAD', 'POST']);

// Request headers that stay here. The cookie belongs to this origin (the web
// session lives in one). Zoom's app context names the user and the meeting.
// The rest describe the hop to this Worker, not the browser.
const WITHHELD_REQUEST_HEADERS = new Set([
  'cookie',
  'host',
  'x-zoom-app-context',
  'x-forwarded-for',
  'x-forwarded-proto',
  'x-real-ip',
  'cf-connecting-ip',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
]);

// PostHog's project token is public and newer SDK endpoints send it as a
// bearer. Any other Authorization header is this app's own (the Zoom session).
const PROJECT_TOKEN_BEARER = /^Bearer phc_/;

export function isAnalyticsRelayPath(pathname) {
  return pathname === ANALYTICS_RELAY_PATH || pathname.startsWith(`${ANALYTICS_RELAY_PATH}/`);
}

function upstreamHeaders(request) {
  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (WITHHELD_REQUEST_HEADERS.has(name)) continue;
    if (name === 'authorization' && !PROJECT_TOKEN_BEARER.test(value)) continue;
    headers.set(name, value);
  }
  // PostHog places a visitor by the address it sees, which would otherwise be
  // Cloudflare's. Absent under `wrangler dev`.
  const ip = request.headers.get('cf-connecting-ip');
  if (ip) headers.set('x-forwarded-for', ip);
  return headers;
}

/**
 * The upstream's answer for the page. The page is same-origin, so PostHog's
 * CORS grant (any origin, with credentials) has no reader here and is not
 * passed on; nor may a third party set a cookie on this origin.
 */
function relayedResponse(upstream) {
  const headers = new Headers(upstream.headers);
  for (const name of [...headers.keys()]) {
    if (name === 'set-cookie' || name.startsWith('access-control-')) headers.delete(name);
  }
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers });
}

/**
 * Pass one analytics request on to PostHog and return its answer.
 *
 * Never throws. With PostHog unreachable it answers 502 and the SDK retries
 * on its own schedule; the timer does not depend on any of this.
 *
 * @param {Request} request
 * @param {URL} url
 * @param {{waitUntil: Function}} ctx
 * @param {{fetchImpl?: typeof fetch, cache?: Cache}} [options] - injectable, for tests
 */
export async function handleAnalyticsRelay(
  request,
  url,
  ctx,
  { fetchImpl = fetch, cache = globalThis.caches?.default } = {}
) {
  if (!RELAYED_METHODS.has(request.method)) {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST' } });
  }

  const path = url.pathname.slice(ANALYTICS_RELAY_PATH.length) || '/';
  const isAsset = path.startsWith('/static/') || path.startsWith('/array/');

  try {
    if (isAsset && request.method === 'GET') {
      // The SDK's scripts and config change with PostHog's releases, not with
      // the visitor: one copy at the edge serves everyone until it expires.
      const cached = await cache?.match(request);
      if (cached) return cached;
      const response = relayedResponse(await fetchImpl(`${ASSET_ORIGIN}${path}${url.search}`));
      if (cache && response.status === 200) {
        // A response the cache refuses (no-store, Vary: *) is simply not kept.
        ctx.waitUntil(cache.put(request, response.clone()).catch(() => {}));
      }
      return response;
    }

    const upstream = await fetchImpl(`${isAsset ? ASSET_ORIGIN : API_ORIGIN}${path}${url.search}`, {
      method: request.method,
      headers: upstreamHeaders(request),
      body: request.method === 'POST' ? request.body : undefined,
    });
    return relayedResponse(upstream);
  } catch (error) {
    console.warn('Analytics relay failed:', error?.message || error);
    return new Response(null, { status: 502 });
  }
}
