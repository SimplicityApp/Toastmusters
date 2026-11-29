// Plain-http requests that reached Cloudflare's edge (#149).
//
// Every redirect in index.js (steps 2a to 2d) used to be https-only, because
// `wrangler dev` rewrites both the request URL and the Host header to the first
// configured route (http://timer.simple-tech.app/...), so a host check alone
// bounces every local request to production. But Cloudflare also hands the
// Worker plain-http requests, and those fell through to the assets with a 200.
// Google's Change of Address check tests http://timer.simple-tech.app/, so the
// old hosts must 301 over http too, in one hop, straight to the new site.
//
// What separates the two: Cloudflare's edge tells the Worker which scheme the
// visitor used in the CF-Visitor header ({"scheme":"http"}). `wrangler dev`
// does not send it, so local traffic keeps being served. The "does not
// redirect local wrangler dev traffic" test in routing.test.js holds this.

/** True when Cloudflare's edge says the visitor came in over plain http. */
function visitorUsedHttp(request) {
  const visitor = request.headers.get('cf-visitor');
  if (!visitor) return false;
  try {
    return JSON.parse(visitor)?.scheme === 'http';
  } catch {
    return false;
  }
}

/**
 * The address a request has on the public web, for the redirects to build on.
 *
 * - An https request: its own URL (the same object).
 * - A plain-http request that came through Cloudflare's edge: a copy of its URL
 *   with the scheme set to https, so every redirect lands on https in one hop.
 * - Anything else, which is `wrangler dev` traffic: null. The redirects leave it
 *   alone, so `npm run cf:dev` serves locally.
 *
 * @param {Request} request
 * @param {URL} url
 * @returns {URL|null}
 */
export function publicUrl(request, url) {
  if (url.protocol === 'https:') return url;
  if (url.protocol !== 'http:' || !visitorUsedHttp(request)) return null;
  const upgraded = new URL(url);
  upgraded.protocol = 'https:';
  return upgraded;
}
