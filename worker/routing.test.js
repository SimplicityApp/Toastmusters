import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import worker from './index.js';
import { FLAG_FALLBACKS } from './flags.js';
import { assetsStub } from './test-helpers.js';

// The asset store, with the files we declare (worker/test-helpers.js: it
// answers like html_handling "auto-trailing-slash", .html names included).
function makeEnv(presentPaths = []) {
  return { ASSETS: assetsStub(vi.fn, presentPaths) };
}

// The paths the Worker asked the asset store for, in order.
const assetPathsFetched = (env) => env.ASSETS.fetch.mock.calls.map(([request]) => new URL(request.url).pathname);

const ctx = { waitUntil: () => {} };

// An ExecutionContext that keeps its waitUntil promises, for routes whose work
// continues after the response (zoom-webhook.test.js uses the same shape).
function createCtx() {
  const promises = [];
  return {
    waitUntil: (p) => promises.push(p),
    pending: () => promises.length,
    _settle: () => Promise.allSettled(promises),
  };
}

// The Map-backed KV the contact capture writes into.
function makeKv() {
  const store = new Map();
  return {
    store,
    get: async (key, type) => {
      const raw = store.get(key);
      if (raw === undefined) return null;
      return type === 'json' ? JSON.parse(raw) : raw;
    },
    put: async (key, value) => { store.set(key, value); },
  };
}

function get(url, { host, method = 'GET', cookie, visitor } = {}) {
  const parsed = new URL(url);
  const headers = { host: host ?? parsed.host };
  if (cookie) headers.cookie = cookie;
  // Cloudflare's edge sends the visitor's scheme; wrangler dev does not.
  if (visitor) headers['cf-visitor'] = JSON.stringify({ scheme: visitor });
  return new Request(url, { method, headers });
}

const setCookies = (res) => res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie')].filter(Boolean);

// The "approved before" mark the install landing sets (worker/reconnect.js).
const APPROVED_SET_COOKIE = /^tt_approved=1; Path=\/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax$/;
// The same landing clears a reconnect-page dismissal, and sets no other cookie.
const CLEAR_DISMISSED_SET_COOKIE = 'tt_reconnect_dismissed=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax';

describe('canonical host redirect', () => {
  it('301s the bare apex host to www, preserving path and query', async () => {
    const res = await worker.fetch(
      get('https://timer.simple-tech.app/toastmasters-timing-chart?ref=x'),
      makeEnv(),
      ctx
    );

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe(
      'https://www.timer.simple-tech.app/toastmasters-timing-chart?ref=x'
    );
  });

  it('301s the dev apex host to its own www counterpart', async () => {
    const res = await worker.fetch(
      get('https://timer-dev.simple-tech.app/'),
      makeEnv(),
      ctx
    );

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://www.timer-dev.simple-tech.app/');
  });

  it('301s the new domain apex to its own www host, preserving path and query', async () => {
    const res = await worker.fetch(
      get('https://timer.toastmusters.com/toastmasters-timing-chart?ref=x'),
      makeEnv(),
      ctx
    );

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe(
      'https://www.timer.toastmusters.com/toastmasters-timing-chart?ref=x'
    );
  });

  it('301s the new dev apex to its own www host', async () => {
    const res = await worker.fetch(get('https://timer-dev.toastmusters.com/'), makeEnv(), ctx);

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://www.timer-dev.toastmusters.com/');
  });

  it('301s the parked bare root toastmusters.com to www', async () => {
    const res = await worker.fetch(get('https://toastmusters.com/'), makeEnv(), ctx);

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://www.toastmusters.com/');
  });

  // The old www host's public pages do move to the new domain, but only with
  // ROOT_ORIGIN set; see "the old simple-tech web host's public pages move to
  // www.toastmusters.com" below. Without it (these tests) nothing redirects.

  // The redirect must never manufacture www.zoom.timer.simple-tech.app — that
  // host does not exist and every Zoom-registered URL depends on the zoom
  // subdomain resolving directly.
  it.each([
    'https://www.timer.simple-tech.app/',
    'https://zoom.timer.simple-tech.app/',
    'https://zoom.timer-dev.simple-tech.app/',
    'https://www.timer-dev.simple-tech.app/',
    'https://www.timer.toastmusters.com/',
    'https://zoom.timer.toastmusters.com/',
    'https://zoom.timer-dev.toastmusters.com/',
    'https://www.timer-dev.toastmusters.com/',
    'https://www.toastmusters.com/',
    'http://localhost:8787/',
    'https://toastmaster-timer.workers.dev/',
  ])('does not redirect %s', async (url) => {
    const env = makeEnv(['/index.html', '/zoom/index.html']);
    const res = await worker.fetch(get(url), env, ctx);

    expect(res.status).not.toBe(301);
    expect(res.headers.get('location')).toBeNull();
  });

  // `wrangler dev` rewrites both the request URL and the Host header to the
  // first configured route, so the apex host appears on every local request.
  // Only the http scheme distinguishes it from production — without that
  // guard, `npm run cf:dev` bounces every request to the live site.
  it('does not redirect local wrangler dev traffic', async () => {
    const env = makeEnv(['/index.html']);
    const res = await worker.fetch(
      new Request('http://timer.simple-tech.app/', {
        headers: { host: 'timer.simple-tech.app' },
      }),
      env,
      ctx
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
  });

  it('handles the Zoom webhook before redirecting, so POST bodies survive', async () => {
    // A 301 on this route would strip the body and break signature
    // verification. The webhook must be reached even on the apex host.
    const res = await worker.fetch(
      new Request('https://timer.simple-tech.app/api/zoom/webhook', {
        method: 'POST',
        headers: { host: 'timer.simple-tech.app', 'content-type': 'application/json' },
        body: JSON.stringify({ event: 'endpoint.url_validation', payload: {} }),
      }),
      makeEnv(),
      ctx
    );

    expect(res.status).not.toBe(301);
  });
});

describe('the old toastmusters.com timer hosts move to www.toastmusters.com', () => {
  const prod = () => ({ ...makeEnv(['/index.html']), ROOT_ORIGIN: 'https://www.toastmusters.com' });

  it.each([
    ['https://timer.toastmusters.com/', 'https://www.toastmusters.com/'],
    ['https://www.timer.toastmusters.com/', 'https://www.toastmusters.com/'],
    ['https://www.timer.toastmusters.com/toastmasters-timing-chart', 'https://www.toastmusters.com/toastmasters-timing-chart'],
    ['https://www.timer.toastmusters.com/app?role=Table%20Topics%20Speech&name=Q', 'https://www.toastmusters.com/timer/app?role=Table%20Topics%20Speech&name=Q'],
    ['https://www.timer.toastmusters.com/web', 'https://www.toastmusters.com/timer/app'],
    ['https://www.timer.toastmusters.com/r/ABCDEFGHJKMNPQRS', 'https://www.toastmusters.com/r/ABCDEFGHJKMNPQRS'],
  ])('301s %s to %s in one hop', async (from, to) => {
    const env = prod();
    const res = await worker.fetch(get(from), env, ctx);

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe(to);
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  // A path that starts with two slashes reads as "another host" when it is
  // resolved against the main site; it was a live open redirect until
  // 2026-12-21 (timer.toastmusters.com//evil.test/x → https://evil.test/x).
  it.each([
    ['https://timer.toastmusters.com//evil.test/x', 'https://www.toastmusters.com//evil.test/x'],
    ['https://www.timer.toastmusters.com///evil.test', 'https://www.toastmusters.com///evil.test'],
    ['https://tabletopics.toastmusters.com//evil.test/x', 'https://www.toastmusters.com/tabletopics//evil.test/x/'],
  ])('keeps %s on the main site', async (from, to) => {
    const res = await worker.fetch(get(from), prod(), ctx);

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe(to);
    expect(new URL(res.headers.get('location')).host).toBe('www.toastmusters.com');
  });

  it('never redirects an API call, whose POST body a 301 would drop', async () => {
    const env = prod();
    const res = await worker.fetch(get('https://www.timer.toastmusters.com/api/stats'), env, ctx);

    expect(res.status).not.toBe(301);
  });

  // zoom.timer.toastmusters.com may become the Zoom app's home; a cached 301
  // there would outlive any change of plan.
  it.each([
    'https://www.timer.simple-tech.app/timer/app',
    'https://zoom.timer.simple-tech.app/',
    'https://zoom.timer.toastmusters.com/',
    'https://www.toastmusters.com/',
  ])('leaves %s alone', async (url) => {
    const res = await worker.fetch(get(url), prod(), ctx);

    expect(res.status).not.toBe(301);
  });

  it('does nothing without ROOT_ORIGIN (dev) or over local http (wrangler dev, no CF-Visitor)', async () => {
    const dev = await worker.fetch(get('https://www.timer.toastmusters.com/'), makeEnv(['/index.html']), ctx);
    const local = await worker.fetch(get('http://www.timer.toastmusters.com/'), prod(), ctx);

    expect(dev.status).toBe(200);
    expect(local.status).toBe(200);
  });
});

// The old simple-tech.app host (#98). Most of its public pages move to the main
// site; the homepage and the guides Google ranks here are served here again
// (SERVED_PAGES in worker/old-web-host.js), and so are its app routes.
const OLD_HOST_SERVED_PAGES = [
  '/',
  '/toastmasters-timer-role-guide',
  '/toastmasters-speech-types-and-timing',
  '/toastmasters-timing-chart',
  '/toastmasters-timer-script',
  '/table-topics-timer',
  '/toastmasters-speech-contest-timing-rules',
  '/toastmasters-timer-zoom-demo',
];

describe("the old simple-tech web host's other public pages move to www.toastmusters.com", () => {
  const prod = () => ({ ...makeEnv(['/index.html']), ROOT_ORIGIN: 'https://www.toastmusters.com' });
  const dev = () => ({ ...makeEnv(['/index.html']), ROOT_ORIGIN: 'https://www.timer-dev.toastmusters.com' });

  it.each([
    // The other guides and the web demo. The bare host takes one hop here, not
    // two (apex to www, then off-site). A trailing slash is dropped.
    ['https://www.timer.simple-tech.app/best-toastmasters-timer-apps/', 'https://www.toastmusters.com/best-toastmasters-timer-apps', prod],
    ['https://www.timer.simple-tech.app/toastmasters-timer-demo?t=30', 'https://www.toastmusters.com/toastmasters-timer-demo?t=30', prod],
    ['https://www.timer.simple-tech.app/tutorials', 'https://www.toastmusters.com/tutorials', prod],
    // The Pro page, but not a club's join link under it (kept below).
    ['https://www.timer.simple-tech.app/pro', 'https://www.toastmusters.com/pro', prod],
    ['https://timer.simple-tech.app/tutorials', 'https://www.toastmusters.com/tutorials', prod],
    ['https://timer-dev.simple-tech.app/tutorials', 'https://www.timer-dev.toastmusters.com/tutorials', dev],
    ['https://www.timer-dev.simple-tech.app/tutorials', 'https://www.timer-dev.toastmusters.com/tutorials', dev],
    // The Zoom listing's pages, which index.js serves from /zoom/*.html.
    ['https://www.timer.simple-tech.app/privacy', 'https://www.toastmusters.com/privacy', prod],
    ['https://www.timer.simple-tech.app/support', 'https://www.toastmusters.com/support', prod],
    ['https://www.timer.simple-tech.app/terms-of-use', 'https://www.toastmusters.com/terms-of-use', prod],
    ['https://www.timer.simple-tech.app/documentation', 'https://www.toastmusters.com/documentation', prod],
    ['https://www.timer-dev.simple-tech.app/privacy', 'https://www.timer-dev.toastmusters.com/privacy', dev],
    // Table Topics, with its path exactly as asked.
    ['https://www.timer.simple-tech.app/tabletopics/topics/', 'https://www.toastmusters.com/tabletopics/topics/', prod],
    ['https://www.timer.simple-tech.app/tabletopics', 'https://www.toastmusters.com/tabletopics', prod],
    ['https://timer.simple-tech.app/tabletopics/today/?q=1', 'https://www.toastmusters.com/tabletopics/today/?q=1', prod],
    ['https://www.timer-dev.simple-tech.app/tabletopics/', 'https://www.timer-dev.toastmusters.com/tabletopics/', dev],
  ])('301s %s to %s in one hop', async (from, to, makeEnvFor) => {
    const env = makeEnvFor();
    const res = await worker.fetch(get(from), env, ctx);

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe(to);
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  // The page's file names the main site as its address; served here, it names
  // this host (worker/old-web-host.test.js runs every page's real file).
  it('serves the homepage and the guides Google ranks here, as their own canonical', async () => {
    const env = { ...prod(), ASSETS: { fetch: vi.fn(async () => new Response(
      '<link rel="canonical" href="https://www.toastmusters.com/x" />',
      { headers: { 'content-type': 'text/html; charset=utf-8' } }
    )) } };

    for (const path of OLD_HOST_SERVED_PAGES) {
      const res = await worker.fetch(get(`https://www.timer.simple-tech.app${path}`), env, ctx);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('x-robots-tag'), path).toBeNull();
      expect(res.headers.get('content-security-policy'), path).toBeTruthy();
      expect(await res.text(), path).toBe('<link rel="canonical" href="https://www.timer.simple-tech.app/x" />');
    }

    const main = await worker.fetch(get('https://www.toastmusters.com/'), env, ctx);
    expect(await main.text()).toBe('<link rel="canonical" href="https://www.toastmusters.com/x" />');
  });

  it('sends a page it serves from the bare host to its own www host', async () => {
    for (const [path, makeEnvFor, www] of [
      ['/', prod, 'https://www.timer.simple-tech.app/'],
      ['/toastmasters-timing-chart?x=1', prod, 'https://www.timer.simple-tech.app/toastmasters-timing-chart?x=1'],
      ['/', dev, 'https://www.timer-dev.simple-tech.app/'],
    ]) {
      const res = await worker.fetch(get(www.replace('www.', '')), makeEnvFor(), ctx);
      expect(res.status, path).toBe(301);
      expect(res.headers.get('location')).toBe(www);
    }
  });

  // The Zoom app opens /pro signed in, through WEB_ORIGIN (worker/auth-handoff.js).
  // On dev that is the old host: a move would leave the session cookie behind.
  it('keeps /pro on the old host while that host is WEB_ORIGIN, and moves the other pages', async () => {
    const env = { ...makeEnv(['/index.html', '/pro']), ROOT_ORIGIN: 'https://www.timer-dev.toastmusters.com', WEB_ORIGIN: 'https://www.timer-dev.simple-tech.app' };
    const page = await worker.fetch(get('https://www.timer-dev.simple-tech.app/pro'), env, ctx);
    const guide = await worker.fetch(get('https://www.timer-dev.simple-tech.app/tutorials'), env, ctx);

    expect(page.status).toBe(200);
    expect(page.headers.get('x-asset-path')).toBe('/pro');
    expect(guide.headers.get('location')).toBe('https://www.timer-dev.toastmusters.com/tutorials');
  });

  // The app on the old host is not a public page: the apex still goes to the
  // old www host, and the app is served from there.
  it('still sends an app path on the bare host to the old www host', async () => {
    const env = prod();
    const res = await worker.fetch(get('https://timer.simple-tech.app/timer/app'), env, ctx);

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/timer/app');
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it('serves the web timer on the old www host as before', async () => {
    const res = await worker.fetch(get('https://www.timer.simple-tech.app/timer/app'), prod(), ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('x-asset-path')).toBe('/index.html');
  });

  // Sign-in, Stripe and the Zoom install all come back to WEB_ORIGIN on this
  // host, so every app route stays and answers as it did before the move. A
  // missed one would break the web timer here, or the install. Each row is the
  // status and Location this host gave before #98, and none points at
  // ROOT_ORIGIN. /app is an app route that was already redirected on this host:
  // to its new path, still here.
  it.each([
    ['/timer/app', 200, null],
    ['/oauth/redirect?code=x', 302, 'https://www.timer.simple-tech.app/oauth/redirect?welcome=new'],
    ['/oauth/redirect?welcome=new', 200, null],
    ['/reconnect', 200, null],
    ['/account', 200, null],
    ['/billing/success', 200, null],
    ['/billing/cancel', 200, null],
    ['/club/admin', 200, null],
    ['/club/manage', 200, null],
    ['/pro/ABC', 200, null],
    ['/r/ABCDEFGHJKMNPQRS', 404, null], // no KV bound here; it still reached the handler
    ['/zoom/', 200, null],
    ['/zoom/privacy', 200, null],
    // The asset store's own clean-URL redirect, on this host.
    ['/zoom/privacy.html', 307, '/zoom/privacy'],
    ['/add-to-zoom', 302, 'https://marketplace.zoom.us/apps/sWHvcm4YShyr6SXQQI8DFw'],
    ['/app', 301, 'https://www.timer.simple-tech.app/timer/app'],
    ['/web', 302, 'https://www.timer.simple-tech.app/timer/app'],
    ['/timer', 302, 'https://www.timer.simple-tech.app/'],
    ['/assets/index.js', 200, null],
    ['/robots.txt', 200, null],
    ['/sitemap.xml', 200, null],
    ['/llms.txt', 200, null],
  ])('keeps %s on the old www host: %i, location %s', async (path, status, location) => {
    const env = {
      ...makeEnv(['/index.html', '/zoom/index.html', '/zoom/privacy.html', '/assets/index.js', '/robots.txt', '/sitemap.xml', '/llms.txt']),
      ROOT_ORIGIN: 'https://www.toastmusters.com',
    };
    const res = await worker.fetch(get(`https://www.timer.simple-tech.app${path}`), env, ctx);

    expect(res.status).toBe(status);
    expect(res.headers.get('location')).toBe(location);
    expect(res.headers.get('cache-control')).not.toBe('public, max-age=86400');
  });

  // Both lists are kept by hand (worker/old-web-host.js) and the sitemap is
  // generated. A page that is in the sitemap but in neither list stays served
  // here by accident, and Google may pick this host as its canonical.
  it('serves or moves every page the sitemap lists', async () => {
    const sitemap = readFileSync(new URL('../apps/web/public/sitemap.xml', import.meta.url), 'utf8');
    const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
    const paths = locs.map((loc) => new URL(loc).pathname);
    expect(paths).toEqual(expect.arrayContaining(OLD_HOST_SERVED_PAGES));
    expect(locs.length).toBeGreaterThan(OLD_HOST_SERVED_PAGES.length);

    for (const loc of locs) {
      const { pathname, search } = new URL(loc);
      const env = prod();
      const res = await worker.fetch(get(`https://www.timer.simple-tech.app${pathname}${search}`), env, ctx);

      if (OLD_HOST_SERVED_PAGES.includes(pathname)) {
        expect(res.status, `${pathname} should be served`).not.toBe(301);
        continue;
      }
      expect(res.status, `${pathname} should be moved`).toBe(301);
      expect(res.headers.get('location'), pathname).toBe(loc);
      expect(env.ASSETS.fetch, pathname).not.toHaveBeenCalled();
    }
  });

  // A 301 on a POST would drop its body; the API routes are matched first.
  it('never redirects an API call on the old www host', async () => {
    const res = await worker.fetch(
      new Request('https://www.timer.simple-tech.app/api/zoom/webhook', {
        method: 'POST',
        headers: { host: 'www.timer.simple-tech.app', 'content-type': 'application/json' },
        body: JSON.stringify({ event: 'endpoint.url_validation', payload: {} }),
      }),
      prod(),
      ctx
    );

    expect(res.status).not.toBe(301);
  });

  // The Zoom app lives on zoom.<domain>, and www.toastmusters.com is where the
  // page moves to: a 301 from either would break the app or loop.
  it.each([
    'https://zoom.timer.simple-tech.app/tutorials',
    'https://zoom.timer-dev.simple-tech.app/tutorials',
    'https://www.toastmusters.com/tutorials',
  ])('leaves %s alone', async (url) => {
    const res = await worker.fetch(get(url), prod(), ctx);

    expect(res.status).not.toBe(301);
  });

  it('does nothing without ROOT_ORIGIN (dev) or over local http (wrangler dev, no CF-Visitor)', async () => {
    const files = ['/tutorials.html'];
    const noRoot = await worker.fetch(get('https://www.timer.simple-tech.app/tutorials'), makeEnv(files), ctx);
    const local = await worker.fetch(get('http://www.timer.simple-tech.app/tutorials'), { ...prod(), ...makeEnv(files) }, ctx);

    expect(noRoot.status).toBe(200);
    expect(local.status).toBe(200);
  });
});

// Plain http that reached Cloudflare's edge (#149). Google's Change of Address
// check tests http://timer.simple-tech.app/, and these used to answer 200. Each
// now takes one hop, straight to its https target: never http -> https on the
// old host -> the new site. Local wrangler dev traffic (no CF-Visitor) is
// covered by 'does not redirect local wrangler dev traffic' above.
describe('plain http through the edge 301s to https in one hop', () => {
  const prod = () => ({ ...makeEnv(['/index.html']), ROOT_ORIGIN: 'https://www.toastmusters.com' });
  const dev = () => ({ ...makeEnv(['/index.html']), ROOT_ORIGIN: 'https://www.timer-dev.toastmusters.com' });

  it.each([
    // The moved pages and hosts land on the main site, as their https URLs do.
    ['http://timer.simple-tech.app/tutorials', 'https://www.toastmusters.com/tutorials', prod],
    ['http://www.timer.simple-tech.app/tutorials/?x=1', 'https://www.toastmusters.com/tutorials?x=1', prod],
    ['http://www.timer.simple-tech.app/tabletopics/', 'https://www.toastmusters.com/tabletopics/', prod],
    ['http://timer.toastmusters.com/', 'https://www.toastmusters.com/', prod],
    ['http://www.timer.toastmusters.com/app', 'https://www.toastmusters.com/timer/app', prod],
    ['http://tabletopics.toastmusters.com/', 'https://www.toastmusters.com/tabletopics/', prod],
    ['http://www.tabletopics.toastmusters.com/topics/x/', 'https://www.toastmusters.com/tabletopics/topics/x/', prod],
    ['http://www.timer-dev.simple-tech.app/tutorials', 'https://www.timer-dev.toastmusters.com/tutorials', dev],
    // The pages the old host serves itself go to its https www address.
    ['http://timer.simple-tech.app/', 'https://www.timer.simple-tech.app/', prod],
    ['http://www.timer.simple-tech.app/', 'https://www.timer.simple-tech.app/', prod],
    ['http://www.timer-dev.simple-tech.app/', 'https://www.timer-dev.simple-tech.app/', dev],
    // The apex goes to https www in one hop.
    ['http://toastmusters.com/', 'https://www.toastmusters.com/', prod],
    ['http://timer.simple-tech.app/timer/app', 'https://www.timer.simple-tech.app/timer/app', prod],
    // Everything else on a web host goes to its own https address.
    ['http://www.toastmusters.com/', 'https://www.toastmusters.com/', prod],
    ['http://www.toastmusters.com/tabletopics/?q=1', 'https://www.toastmusters.com/tabletopics/?q=1', prod],
    ['http://www.timer.simple-tech.app/timer/app?role=x', 'https://www.timer.simple-tech.app/timer/app?role=x', prod],
  ])('%s -> %s', async (from, to, makeEnvFor) => {
    const env = makeEnvFor();
    const res = await worker.fetch(get(from, { visitor: 'http' }), env, ctx);

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe(to);
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it('upgrades even without ROOT_ORIGIN, keeping the host', async () => {
    const res = await worker.fetch(get('http://www.timer.simple-tech.app/', { visitor: 'http' }), makeEnv(['/index.html']), ctx);

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/');
  });

  // The Zoom client only loads zoom.<domain> over https; its hosts are left as they were.
  it.each([
    'http://zoom.timer.simple-tech.app/',
    'http://zoom.timer.toastmusters.com/',
  ])('leaves %s alone', async (url) => {
    const res = await worker.fetch(get(url, { visitor: 'http' }), { ...makeEnv(['/zoom/index.html']), ROOT_ORIGIN: 'https://www.toastmusters.com' }, ctx);

    expect(res.status).not.toBe(301);
  });

  it('never redirects an API call, whose POST body a 301 would drop', async () => {
    const res = await worker.fetch(get('http://www.timer.toastmusters.com/api/stats', { visitor: 'http' }), prod(), ctx);

    expect(res.status).not.toBe(301);
  });
});

describe('/add-to-zoom', () => {
  it("sends people to this deployment's Zoom install screen", async () => {
    const env = { ...makeEnv([]), ZOOM_CLIENT_ID: 'client-123', WEB_ORIGIN: 'https://www.timer.simple-tech.app' };
    const res = await worker.fetch(get('https://www.toastmusters.com/add-to-zoom'), env, ctx);

    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('location'));
    expect(location.origin + location.pathname).toBe('https://zoom.us/oauth/authorize');
    expect(location.searchParams.get('client_id')).toBe('client-123');
    expect(location.searchParams.get('redirect_uri')).toBe('https://www.timer.simple-tech.app/oauth/redirect');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('falls back to the Marketplace listing when no install link is configured', async () => {
    const res = await worker.fetch(get('https://www.toastmusters.com/add-to-zoom'), makeEnv([]), ctx);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://marketplace.zoom.us/apps/sWHvcm4YShyr6SXQQI8DFw');
  });
});

// #160: the Zoom app can only open allow-listed domains, so its "Buy me a
// coffee" opens www.toastmusters.com/coffee and the Worker sends it on. A 302,
// not a 301, so browsers don't cache it and the target can change later.
describe('/coffee', () => {
  const PATRON_URL = 'https://buymeacoffee.com/shuhao';

  it.each(['https://www.toastmusters.com/coffee', 'https://www.timer-dev.simple-tech.app/coffee'])(
    '302s %s to the Buy Me a Coffee page',
    async (url) => {
      const env = makeEnv(['/index.html', '/404.html']);
      const res = await worker.fetch(get(url), env, ctx);

      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(PATRON_URL);
    }
  );

  it('leaves the zoom host\'s sidebar routing alone', async () => {
    const env = makeEnv(['/zoom/index.html']);
    const res = await worker.fetch(get('https://zoom.timer-dev.simple-tech.app/coffee'), env, ctx);

    expect(res.headers.get('location')).not.toBe(PATRON_URL);
  });
});

// The short address for Speaker Passport, the suite's product on its own host.
// The passport counts visits by `from`, and only the exact value `timer`.
describe('/passport', () => {
  const PASSPORT = 'https://passport.toastmusters.com/?from=timer';

  it.each([
    'https://www.toastmusters.com/passport',
    'https://www.toastmusters.com/passport/',
    'https://www.timer-dev.toastmusters.com/passport',
  ])('302s %s to Speaker Passport, not cached and not indexed', async (url) => {
    const env = makeEnv(['/index.html', '/404.html']);
    const res = await worker.fetch(get(url), env, ctx);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(PASSPORT);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(assetPathsFetched(env)).toEqual([]);
  });

  // The old web host sends most other pages to the main site first
  // (worker/old-web-host.js, on with ROOT_ORIGIN). This one takes a single hop.
  it('302s the old web host straight to Speaker Passport', async () => {
    const env = { ...makeEnv(['/index.html', '/404.html']), ROOT_ORIGIN: 'https://www.toastmusters.com' };
    const res = await worker.fetch(get('https://www.timer.simple-tech.app/passport'), env, ctx);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(PASSPORT);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
  });

  it.each(['/passport', '/passport/'])('leaves %s on the zoom host to the sidebar app', async (path) => {
    const env = makeEnv(['/zoom/index.html']);
    const res = await worker.fetch(get(`https://zoom.timer.toastmusters.com${path}`), env, ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
  });

  it('answers only the exact path', async () => {
    const env = makeEnv(['/index.html', '/404.html']);
    const res = await worker.fetch(get('https://www.toastmusters.com/passports'), env, ctx);

    expect(res.headers.get('location')).toBeNull();
  });
});

describe('/tabletopics is served from this Worker\'s own assets', () => {
  const env = () => makeEnv(['/index.html', '/404.html', '/tabletopics/', '/tabletopics/404.html', '/tabletopics/today/']);

  it.each(['/tabletopics/', '/tabletopics/today/'])('serves %s with the Table Topics CSP', async (path) => {
    const res = await worker.fetch(get(`https://www.toastmusters.com${path}`), env(), ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("script-src 'self' https://e.simple-tech.app");
    expect(res.headers.get('content-security-policy')).not.toContain("'unsafe-inline' https://e.simple-tech.app");
  });

  it('answers a missing page with its own 404, never the timer shell', async () => {
    const res = await worker.fetch(get('https://www.toastmusters.com/tabletopics/nope'), env(), ctx);

    expect(res.status).toBe(404);
    expect(res.headers.get('x-asset-path')).toBe('/tabletopics/404.html');
  });

  it('leaves look-alike paths and the Zoom host alone', async () => {
    const e = env();
    const lookalike = await worker.fetch(get('https://www.toastmusters.com/tabletopics-old'), e, ctx);
    const zoom = await worker.fetch(get('https://zoom.timer.simple-tech.app/tabletopics/'), e, ctx);

    expect(lookalike.headers.get('x-asset-path')).toBe('/404.html');
    expect(zoom.headers.get('content-security-policy')).toContain('zoom');
  });
});

describe('the web timer moved from /app to /timer/app', () => {
  it('301s /app to /timer/app and keeps the query', async () => {
    const env = makeEnv(['/index.html']);
    const res = await worker.fetch(
      get('https://www.timer.simple-tech.app/app?role=Table%20Topics%20Speech&name=Test'),
      env,
      ctx
    );

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe(
      'https://www.timer.simple-tech.app/timer/app?role=Table%20Topics%20Speech&name=Test'
    );
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it('sends /web straight to /timer/app in one hop', async () => {
    const env = makeEnv(['/index.html']);
    const res = await worker.fetch(get('https://www.timer.simple-tech.app/web'), env, ctx);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/timer/app');
  });

  // /timer is held for a timer landing page should / become a suite home; a
  // 302 is not cached, so the URL stays free to change its answer later.
  it.each(['/timer', '/timer/'])('points %s at the landing page with a 302', async (path) => {
    const env = makeEnv(['/index.html']);
    const res = await worker.fetch(get(`https://www.toastmusters.com${path}`), env, ctx);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://www.toastmusters.com/');
  });
});

describe('404 handling', () => {
  it('serves the SPA shell with 200 for real app routes', async () => {
    const env = makeEnv(['/index.html']);

    for (const path of ['/', '/timer/app', '/oauth/redirect', '/club/admin', '/club/manage', '/reconnect', '/reconnect/']) {
      const res = await worker.fetch(
        get(`https://www.timer.simple-tech.app${path}`),
        env,
        ctx
      );
      expect(res.status, `${path} should be 200`).toBe(200);
      expect(res.headers.get('x-asset-path')).toBe('/index.html');
    }
  });

  // The officer's shareable activation link. Its tail is a club code, so the
  // set of valid paths cannot be enumerated the way SPA_ROUTES enumerates the
  // rest — it has to match on the prefix.
  it('serves the root SPA shell for /pro/<code>', async () => {
    const env = makeEnv(['/index.html', '/404.html']);

    for (const path of ['/pro/DTSP-7K2QM9', '/pro/dtsp7k2qm9']) {
      const res = await worker.fetch(get(`https://www.timer.simple-tech.app${path}`), env, ctx);
      expect(res.status, `${path} should be 200`).toBe(200);
      expect(res.headers.get('x-asset-path')).toBe('/index.html');
    }

    // Bare /pro is not an app route: without its page it is a 404 ...
    expect((await worker.fetch(get('https://www.timer.simple-tech.app/pro'), env, ctx)).status).toBe(404);
  });

  // ... and with it (apps/web/public/pro.html, which the assets binding serves
  // at /pro), the page, while a code under /pro still opens the app.
  it('serves the Pro page at bare /pro, and still the SPA shell for /pro/<code>', async () => {
    const env = makeEnv(['/index.html', '/404.html', '/pro']);
    const page = await worker.fetch(get('https://www.toastmusters.com/pro'), env, ctx);
    expect(page.status).toBe(200);
    expect(page.headers.get('x-asset-path')).toBe('/pro');
    const join = await worker.fetch(get('https://www.toastmusters.com/pro/DTSP-7K2QM9'), env, ctx);
    expect(join.status).toBe(200);
    expect(join.headers.get('x-asset-path')).toBe('/index.html');
  });

  // The club logo is an API route, not an asset the SPA owns: it must never
  // fall through to the shell, or the badge compositor would be handed HTML to
  // decode as an image.
  it('never serves the SPA shell for /api/club-assets/*', async () => {
    const env = { ...makeEnv(['/index.html', '/404.html']), CARD_ASSETS: undefined };

    const res = await worker.fetch(
      get('https://www.timer.simple-tech.app/api/club-assets/club-1/abc.png'),
      env,
      ctx
    );

    // 503 because no bucket is bound here — the point is that it reached the
    // handler rather than the asset store.
    expect(res.status).toBe(503);
    expect(res.headers.get('x-asset-path')).toBeNull();
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  // A shared report is Worker-rendered HTML, not an SPA route: a link-preview
  // crawler does not run JavaScript, so the OG tags have to be in the bytes the
  // Worker returns. Falling through to the shell would hand every crawler the
  // same generic card.
  it('never serves the SPA shell for /r/<token>', async () => {
    const env = { ...makeEnv(['/index.html', '/404.html']), PROFILES: undefined };

    const res = await worker.fetch(
      get('https://www.timer.simple-tech.app/r/ABCDEFGHJKMNPQRS'),
      env,
      ctx
    );

    // 404 because no KV is bound here — the point is that it reached the
    // handler rather than the asset store.
    expect(res.status).toBe(404);
    expect(res.headers.get('x-asset-path')).toBeNull();
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it('returns a real 404 for unknown paths instead of a soft 404', async () => {
    const env = makeEnv(['/index.html', '/404.html']);
    const res = await worker.fetch(
      get('https://www.timer.simple-tech.app/does-not-exist'),
      env,
      ctx
    );

    expect(res.status).toBe(404);
    expect(res.headers.get('x-asset-path')).toBe('/404.html');
  });

  it('still serves existing static content pages', async () => {
    const env = makeEnv(['/toastmasters-timing-chart.html', '/404.html']);
    // html_handling resolves the clean URL, so ASSETS answers 200 directly.
    env.ASSETS.fetch = vi.fn(() =>
      Promise.resolve(new Response('chart', { status: 200 }))
    );

    const res = await worker.fetch(
      get('https://www.timer.simple-tech.app/toastmasters-timing-chart'),
      env,
      ctx
    );

    expect(res.status).toBe(200);
  });

  it('keeps the Zoom SPA fallback permissive for deep links', async () => {
    const env = makeEnv(['/zoom/index.html']);
    const res = await worker.fetch(
      get('https://zoom.timer.simple-tech.app/some/zoom/deep/link'),
      env,
      ctx
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('x-asset-path')).toBe('/zoom/index.html');
  });
});

// Cloudflare's "Asset cache hit rate" counts as a miss every asset request that
// never reads the cache: a lookup that 404s, and html_handling's 307 from a
// .html name to its clean URL. Each page the Worker serves should cost the one
// request that reads the file, and the browser should not ask again for a
// bundle whose name already says it cannot change.
describe('asset requests', () => {
  const files = ['/index.html', '/404.html', '/zoom/index.html', '/zoom/privacy.html', '/assets/index-abc123.js'];

  it.each([
    ['the Zoom shell on the zoom host', 'https://zoom.timer.simple-tech.app/', ['/zoom/'], 200, '/zoom/index.html'],
    ['the Zoom shell by path', 'https://www.toastmusters.com/zoom/', ['/zoom/'], 200, '/zoom/index.html'],
    ['a root page that lives under /zoom', 'https://www.toastmusters.com/privacy', ['/zoom/privacy'], 200, '/zoom/privacy.html'],
    ['a web app route', 'https://www.toastmusters.com/timer/app', ['/'], 200, '/index.html'],
    ['a club activation link', 'https://www.toastmusters.com/pro/DTSP-7K2QM9', ['/'], 200, '/index.html'],
    ['an unknown path', 'https://www.toastmusters.com/.env', ['/.env', '/404'], 404, '/404.html'],
  ])('fetches %s by clean URL, with no lookup bound to miss', async (_, url, paths, status, file) => {
    const env = makeEnv(files);
    const res = await worker.fetch(get(url), env, ctx);

    expect(res.status).toBe(status);
    expect(res.headers.get('x-asset-path')).toBe(file);
    expect(assetPathsFetched(env)).toEqual(paths);
  });

  // "/" is index.html itself. Passing the browser's own request lets the asset
  // store answer its If-None-Match with a 304.
  it('hands the homepage request itself to the asset store', async () => {
    const env = makeEnv(files);
    const request = get('https://www.toastmusters.com/');
    const res = await worker.fetch(request, env, ctx);

    expect(res.headers.get('x-asset-path')).toBe('/index.html');
    expect(env.ASSETS.fetch).toHaveBeenCalledTimes(1);
    expect(env.ASSETS.fetch).toHaveBeenCalledWith(request);
  });

  it.each([
    'https://www.toastmusters.com/assets/index-abc123.js',
    'https://www.toastmusters.com/zoom/assets/index-def456.js',
    'https://zoom.timer.simple-tech.app/assets/index-def456.js',
    'https://zoom.timer.simple-tech.app/zoom/assets/index-def456.js',
  ])('caches the hashed bundle %s for a year, immutable', async (url) => {
    const env = makeEnv(['/assets/index-abc123.js', '/zoom/assets/index-def456.js']);
    const res = await worker.fetch(get(url), env, ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
  });

  // A tab still running an old build asks for chunks a deploy removed. Its 404
  // must not be kept for a year.
  // /zoom/... misses go to the Zoom shell (deep links), so a missing chunk
  // there must be kept out of that fallback: a 200 shell under a chunk's name
  // would be cached as that chunk for a year (found in the real Zoom run,
  // zoom-app-load ZL-02).
  it.each([
    'https://www.toastmusters.com/assets/index-gone.js',
    'https://zoom.timer.simple-tech.app/assets/index-gone.js',
    'https://zoom.timer.simple-tech.app/zoom/assets/index-gone.js',
    'https://www.toastmusters.com/zoom/assets/index-gone.js',
  ])('answers a missing chunk with an uncached 404: %s', async (url) => {
    const env = makeEnv(['/404.html', '/zoom/index.html']);
    const res = await worker.fetch(get(url), env, ctx);

    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control') ?? '').not.toContain('immutable');
  });

  it('leaves pages to revalidate', async () => {
    const env = makeEnv(files);
    for (const url of ['https://www.toastmusters.com/', 'https://www.toastmusters.com/timer/app']) {
      const res = await worker.fetch(get(url), env, ctx);
      expect(res.headers.get('cache-control') ?? '', url).not.toContain('immutable');
    }
  });
});

// The asset store ignores Range: Chromium cannot seek a video that comes back
// whole, so the Worker answers the range itself (worker/byte-range.js).
describe('video byte ranges', () => {
  const VIDEO = Uint8Array.from({ length: 1000 }, (_, i) => i % 256);

  // The asset store as production answers a video: 200, the whole file, and
  // no Cache-Control when the request carries a Range (asset-worker isCacheable).
  // In workerd its Content-Length never reaches the Worker's headers.
  function videoEnv({ etag = '"v1"', withLength = true } = {}) {
    return {
      ASSETS: {
        fetch: vi.fn(async (request) => {
          const headers = { 'content-type': 'video/mp4', etag };
          if (withLength) headers['content-length'] = String(VIDEO.length);
          if (!request.headers.has('range')) headers['cache-control'] = 'public, max-age=0, must-revalidate';
          return new Response(VIDEO.slice(), { status: 200, headers });
        }),
      },
    };
  }

  const range = (url, value) => new Request(url, { headers: { host: new URL(url).host, range: value } });

  it.each([
    'https://www.toastmusters.com/video/tutorials/first-speech.mp4',
    'https://www.toastmusters.com/zoom/use-app-demo.mp4',
  ])('answers a range of %s with a 206, security headers kept', async (url) => {
    const env = videoEnv();
    const res = await worker.fetch(range(url, 'bytes=100-199'), env, ctx);

    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 100-199/1000');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(VIDEO.slice(100, 200));
    expect(res.headers.get('content-security-policy')).toBeTruthy();
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('asks the asset store without the Range, so its answer keeps Cache-Control', async () => {
    const env = videoEnv();
    const res = await worker.fetch(range('https://www.toastmusters.com/video/hero-loop.mp4', 'bytes=0-1'), env, ctx);

    const [asked] = env.ASSETS.fetch.mock.calls[0];
    expect(asked.headers.has('range')).toBe(false);
    expect(res.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
  });

  it('counts a video the asset store gives no length for, then asks for it again to send the range', async () => {
    const env = videoEnv({ etag: '"routing-unmeasured"', withLength: false });
    const url = 'https://www.toastmusters.com/video/tutorials/agenda.mp4';

    const first = await worker.fetch(range(url, 'bytes=900-'), env, ctx);
    expect(first.status).toBe(206);
    expect(first.headers.get('content-range')).toBe('bytes 900-999/1000');
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(VIDEO.slice(900));
    expect(env.ASSETS.fetch).toHaveBeenCalledTimes(2);

    const second = await worker.fetch(range(url, 'bytes=0-1'), env, ctx);
    expect(second.headers.get('content-range')).toBe('bytes 0-1/1000');
    expect(env.ASSETS.fetch).toHaveBeenCalledTimes(3);
  });

  it('offers ranges on the whole video', async () => {
    const res = await worker.fetch(get('https://www.toastmusters.com/video/hero-loop.mp4'), videoEnv(), ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('accept-ranges')).toBe('bytes');
  });

  it('answers a page asked with a Range in full, as before', async () => {
    const env = makeEnv(['/index.html']);
    const res = await worker.fetch(range('https://www.toastmusters.com/', 'bytes=0-1'), env, ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('x-asset-path')).toBe('/index.html');
    expect(res.headers.has('content-range')).toBe(false);
  });
});

describe('robots.txt', () => {
  it('serves a plain-text disallow on the zoom subdomain', async () => {
    const res = await worker.fetch(
      get('https://zoom.timer.simple-tech.app/robots.txt'),
      makeEnv(),
      ctx
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(await res.text()).toContain('Disallow: /');
  });

  it('leaves the root robots.txt to static assets', async () => {
    const env = makeEnv(['/robots.txt']);
    const res = await worker.fetch(
      get('https://www.timer.simple-tech.app/robots.txt'),
      env,
      ctx
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('x-asset-path')).toBe('/robots.txt');
  });
});

describe('indexing headers', () => {
  it('marks the OAuth callback noindex', async () => {
    const env = makeEnv(['/index.html']);
    const res = await worker.fetch(
      get('https://www.timer.simple-tech.app/oauth/redirect'),
      env,
      ctx
    );

    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  });

  it('marks web timer deep links noindex, but not bare /timer/app', async () => {
    const env = makeEnv(['/index.html']);
    const deep = await worker.fetch(
      get('https://www.timer.simple-tech.app/timer/app?role=Table%20Topics%20Speech&name=Test'),
      env,
      ctx
    );
    const bare = await worker.fetch(get('https://www.timer.simple-tech.app/timer/app'), env, ctx);

    expect(deep.status).toBe(200);
    expect(deep.headers.get('x-robots-tag')).toBe('noindex');
    expect(bare.headers.get('x-robots-tag')).toBeNull();
  });

  // A way back for existing users, not a page for search results.
  it('marks the reconnect page noindex', async () => {
    const env = makeEnv(['/index.html']);

    for (const path of ['/reconnect', '/reconnect/', '/reconnect?from=zoom']) {
      const res = await worker.fetch(get(`https://www.timer.simple-tech.app${path}`), env, ctx);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('x-asset-path'), path).toBe('/index.html');
      expect(res.headers.get('x-robots-tag'), path).toBe('noindex');
    }
  });

  it('does not mark look-alike paths noindex', async () => {
    const env = makeEnv(['/index.html', '/404.html']);
    const res = await worker.fetch(get('https://www.timer.simple-tech.app/reconnect-old'), env, ctx);

    expect(res.status).toBe(404);
    expect(res.headers.get('x-robots-tag')).toBeNull();
  });

  it('does not mark ordinary pages noindex', async () => {
    const env = makeEnv(['/index.html']);

    for (const host of ['www.timer.simple-tech.app', 'www.toastmusters.com']) {
      const res = await worker.fetch(get(`https://${host}/`), env, ctx);
      expect(res.headers.get('x-robots-tag'), host).toBeNull();
    }
  });

  // Google listed 12 dev pages: the dev hosts serve the same pages as production.
  it('marks every page on the dev web hosts noindex', async () => {
    const env = makeEnv(['/index.html', '/404.html', '/toastmasters-timing-chart.html', '/zoom/privacy.html']);

    for (const host of ['www.timer-dev.toastmusters.com', 'www.timer-dev.simple-tech.app']) {
      for (const path of ['/', '/toastmasters-timing-chart', '/privacy', '/timer/app', '/timer/app?name=x', '/nope']) {
        const res = await worker.fetch(get(`https://${host}${path}`), env, ctx);
        expect(res.headers.get('x-robots-tag'), `${host}${path}`).toBe('noindex, nofollow');
      }
    }
  });

  // The Zoom app says noindex in its own HTML; its headers are not touched.
  it('adds no robots header to the Zoom app on dev', async () => {
    const env = makeEnv(['/zoom/index.html']);

    for (const url of ['https://zoom.timer-dev.toastmusters.com/', 'https://www.timer-dev.toastmusters.com/zoom/']) {
      const res = await worker.fetch(get(url), env, ctx);
      expect(res.status, url).toBe(200);
      expect(res.headers.get('x-robots-tag'), url).toBeNull();
    }
  });
});

describe('the Zoom identity endpoint is reachable from every host', () => {
  const CLIENT_SECRET = 'routing-test-client-secret';

  function post(url, { host, body = {} } = {}) {
    const parsed = new URL(url);
    return new Request(url, {
      method: 'POST',
      headers: { host: host ?? parsed.host, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  const env = (assets = []) => ({ ...makeEnv(assets), ZOOM_CLIENT_SECRET: CLIENT_SECRET });

  // The Zoom app is served from zoom.<domain>, where every unmatched path is
  // rewritten to the SPA shell. The endpoint has to be matched before that or
  // the app would get HTML back when it asks who the user is.
  it('answers on the zoom subdomain instead of falling through to the SPA', async () => {
    const res = await worker.fetch(
      post('https://zoom.timer.simple-tech.app/api/zoom/session'),
      env(['/zoom/index.html']),
      ctx
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ identified: false, isGuest: false, flags: FLAG_FALLBACKS });
  });

  // A 301 drops the POST body, taking the app context with it.
  it('is not redirected away from the bare apex host', async () => {
    const res = await worker.fetch(
      post('https://timer.simple-tech.app/api/zoom/session'),
      env(),
      ctx
    );

    expect(res.status).toBe(200);
  });

  it('answers on the www host too', async () => {
    const res = await worker.fetch(
      post('https://www.timer.simple-tech.app/api/zoom/session'),
      env(),
      ctx
    );

    expect(res.status).toBe(200);
  });

  it('never lets a per-user answer reach a cache', async () => {
    const res = await worker.fetch(
      post('https://zoom.timer.simple-tech.app/api/zoom/session'),
      env(),
      ctx
    );

    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });
});

describe('the analytics relay is reachable from every host', () => {
  // PostHog, stubbed: the route calls the network's fetch.
  function stubPostHog() {
    const posthog = vi.fn(async () => new Response('{"status":1}', { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', posthog);
    return posthog;
  }

  const event = (url) => new Request(url, { method: 'POST', headers: { host: new URL(url).host }, body: 'batch' });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // #195. On zoom.<domain> every unmatched path is the SPA shell: an event
  // answered with HTML is an event lost, and a script answered with HTML is a
  // syntax error in the page.
  it('passes an event from the zoom host on to PostHog instead of answering with the shell', async () => {
    const posthog = stubPostHog();
    const env = makeEnv(['/zoom/index.html']);

    const res = await worker.fetch(event('https://zoom.timer.simple-tech.app/api/relay/e/?ip=0'), env, ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 1 });
    expect(posthog.mock.calls[0][0]).toBe('https://us.i.posthog.com/e/?ip=0');
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  // A 301 drops the POST body, and the batch with it.
  it('is not redirected away from the bare apex host', async () => {
    stubPostHog();

    const res = await worker.fetch(event('https://timer.simple-tech.app/api/relay/e/'), makeEnv(), ctx);

    expect(res.status).toBe(200);
  });

  it("serves the SDK's remote config on the zoom host from PostHog's asset host", async () => {
    const posthog = stubPostHog();

    await worker.fetch(get('https://zoom.timer.simple-tech.app/api/relay/array/phc_test/config.js'), makeEnv(), ctx);

    expect(posthog.mock.calls[0][0]).toBe('https://us-assets.i.posthog.com/array/phc_test/config.js');
  });
});

describe('the Zoom contact endpoint', () => {
  const env = (assets = []) => ({ ...makeEnv(assets), SESSION_SIGNING_KEY: 'k', PROFILES: { get: async () => null, put: async () => {} } });

  it('is routed on every host, ahead of the SPA and the www redirect', async () => {
    for (const host of ['zoom.timer.simple-tech.app', 'timer.simple-tech.app', 'www.timer.simple-tech.app']) {
      const res = await worker.fetch(get(`https://${host}/api/zoom/contact`), env(['/zoom/index.html', '/index.html']), ctx);
      expect(res.status, host).toBe(405);
      expect(res.headers.get('content-type')).toContain('application/json');
    }
  });

  it('answers 401 to a POST without a session', async () => {
    const res = await worker.fetch(
      new Request('https://zoom.timer.simple-tech.app/api/zoom/contact', {
        method: 'POST',
        headers: { host: 'zoom.timer.simple-tech.app', 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'c', codeVerifier: 'v'.repeat(64) }),
      }),
      env(['/zoom/index.html']),
      ctx
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('routes the answer about email updates on every host the same way', async () => {
    for (const host of ['zoom.timer.simple-tech.app', 'timer.simple-tech.app', 'www.timer.simple-tech.app']) {
      const res = await worker.fetch(get(`https://${host}/api/zoom/email-updates`), env(['/zoom/index.html', '/index.html']), ctx);
      expect(res.status, host).toBe(405);
      expect(res.headers.get('content-type')).toContain('application/json');
    }
  });
});

describe('the first-open endpoint', () => {
  const env = (assets = []) => ({ ...makeEnv(assets), SESSION_SIGNING_KEY: 'k', PROFILES: { get: async () => null, put: async () => {} } });

  it('is routed on every host, ahead of the SPA and the www redirect', async () => {
    for (const host of ['zoom.timer.simple-tech.app', 'timer.simple-tech.app', 'www.timer.simple-tech.app']) {
      const res = await worker.fetch(get(`https://${host}/api/zoom/first-open`), env(['/zoom/index.html', '/index.html']), ctx);
      expect(res.status, host).toBe(405);
      expect(res.headers.get('content-type')).toContain('application/json');
    }
  });

  it('answers 401 to a POST without a session, and never touches KV for it', async () => {
    const PROFILES = { get: vi.fn(async () => null), put: vi.fn(async () => {}) };
    const res = await worker.fetch(
      new Request('https://zoom.timer.simple-tech.app/api/zoom/first-open', {
        method: 'POST',
        headers: { host: 'zoom.timer.simple-tech.app' },
      }),
      { ...env(['/zoom/index.html']), PROFILES },
      ctx
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(PROFILES.get).not.toHaveBeenCalled();
  });
});

describe('/oauth/redirect: sign-in callback vs Marketplace install', () => {
  // Sign-in released, unless a case says otherwise.
  const authEnv = (FLAGS_FORCE = '1') => ({
    ...makeEnv(['/index.html']),
    SESSION_SIGNING_KEY: 'k',
    ZOOM_CLIENT_ID: 'cid',
    ZOOM_CLIENT_SECRET: 'sec',
    WEB_ORIGIN: 'https://www.timer.simple-tech.app',
    FLAGS_FORCE,
  });

  // The Marketplace "Add" flow lands here with a code and no state. It is sent
  // on to a clean URL that names the outcome, and the browser is marked as one
  // that has approved the app; never a session, whether or not web sign-in is
  // released.
  it('redirects an install callback without state to ?welcome=new and marks the browser', async () => {
    for (const FLAGS_FORCE of ['1', '0']) {
      const env = authEnv(FLAGS_FORCE);
      const res = await worker.fetch(get('https://www.timer.simple-tech.app/oauth/redirect?code=abc'), env, ctx);
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/oauth/redirect?welcome=new');
      expect(res.headers.get('cache-control')).toBe('no-store');
      const cookies = setCookies(res);
      expect(cookies).toHaveLength(2);
      expect(cookies[0]).toMatch(APPROVED_SET_COOKIE);
      expect(cookies[1]).toBe(CLEAR_DISMISSED_SET_COOKIE);
      expect(env.ASSETS.fetch).not.toHaveBeenCalled();
    }
  });

  it('redirects a browser that already carries the mark to ?welcome=back, and renews it', async () => {
    const res = await worker.fetch(get('https://www.timer.simple-tech.app/oauth/redirect?code=abc', { cookie: 'tt_approved=1' }), authEnv(), ctx);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/oauth/redirect?welcome=back');
    expect(setCookies(res)[0]).toMatch(APPROVED_SET_COOKIE);
  });

  // Where the redirect lands: the install-success page, served as before.
  it('serves the SPA for the redirected landing, and sets nothing', async () => {
    for (const welcome of ['new', 'back']) {
      const res = await worker.fetch(get(`https://www.timer.simple-tech.app/oauth/redirect?welcome=${welcome}`, { cookie: 'tt_approved=1' }), authEnv(), ctx);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-asset-path')).toBe('/index.html');
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    }
  });

  // The zoom.<domain> host serves the Zoom shell for every path, this one too.
  it('leaves an install callback on the zoom host to the Zoom shell', async () => {
    const env = { ...authEnv(), ...makeEnv(['/zoom/index.html']) };
    const res = await worker.fetch(get('https://zoom.timer.simple-tech.app/oauth/redirect?code=abc', { cookie: 'tt_approved=1' }), env, createCtx());
    expect(res.status).toBe(200);
    expect(res.headers.get('x-asset-path')).toBe('/zoom/index.html');
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  // The install door spends Zoom's code in the background to save the user's
  // contact. The redirect must not wait for it: Zoom is held here until the
  // redirect has already been answered.
  it('saves the installing user\'s contact in the background, after answering the redirect', async () => {
    for (const FLAGS_FORCE of ['1', '0']) {
      const kv = makeKv();
      const env = { ...authEnv(FLAGS_FORCE), PROFILES: kv };
      const backgroundCtx = createCtx();

      let releaseZoom;
      const zoomHeld = new Promise((resolve) => { releaseZoom = resolve; });
      const realFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (url) => {
        await zoomHeld;
        return String(url).includes('/oauth/token')
          ? new Response(JSON.stringify({ access_token: 'at' }), { status: 200 })
          : new Response(JSON.stringify({ id: 'zoom-installer', email: 'Installer@Example.com', first_name: 'Ina' }), { status: 200 });
      });
      try {
        const res = await worker.fetch(get('https://www.timer.simple-tech.app/oauth/redirect?code=abc'), env, backgroundCtx);
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/oauth/redirect?welcome=new');
        expect(setCookies(res)).toHaveLength(2);
        expect(setCookies(res)[0]).toMatch(APPROVED_SET_COOKIE);
        expect(setCookies(res)[1]).toBe(CLEAR_DISMISSED_SET_COOKIE);
        expect(kv.store.size).toBe(0);
        expect(backgroundCtx.pending()).toBe(1);

        releaseZoom();
        await backgroundCtx._settle();

        expect(JSON.parse(kv.store.get('contact:zoom:zoom-installer'))).toMatchObject({
          email: 'installer@example.com', firstName: 'Ina', lastName: null,
        });
        const [tokenUrl, init] = globalThis.fetch.mock.calls[0];
        expect(tokenUrl).toBe('https://zoom.us/oauth/token');
        expect(new URLSearchParams(init.body).get('redirect_uri')).toBe('https://www.timer.simple-tech.app/oauth/redirect');
        expect(new URLSearchParams(init.body).get('code')).toBe('abc');
      } finally {
        globalThis.fetch = realFetch;
      }
    }
  });

  // The old host's public pages 301 to ROOT_ORIGIN (#98), but the install landing
  // is an app route and stays: Zoom sends the user to WEB_ORIGIN/oauth/redirect,
  // and the code can only be spent with that same redirect_uri. If this page
  // moved, every Marketplace install would lose its page and its contact.
  it('keeps the install landing on the old www host once its public pages move', async () => {
    const kv = makeKv();
    const env = { ...authEnv(), ROOT_ORIGIN: 'https://www.toastmusters.com', PROFILES: kv };
    const backgroundCtx = createCtx();
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url) =>
      String(url).includes('/oauth/token')
        ? new Response(JSON.stringify({ access_token: 'at' }), { status: 200 })
        : new Response(JSON.stringify({ id: 'zoom-installer', email: 'installer@example.com' }), { status: 200 })
    );
    try {
      const res = await worker.fetch(get('https://www.timer.simple-tech.app/oauth/redirect?code=abc'), env, backgroundCtx);
      await backgroundCtx._settle();

      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/oauth/redirect?welcome=new');
      expect(setCookies(res)[0]).toMatch(APPROVED_SET_COOKIE);

      const [tokenUrl, init] = globalThis.fetch.mock.calls[0];
      expect(tokenUrl).toBe('https://zoom.us/oauth/token');
      expect(new URLSearchParams(init.body).get('redirect_uri')).toBe('https://www.timer.simple-tech.app/oauth/redirect');
      expect(JSON.parse(kv.store.get('contact:zoom:zoom-installer'))).toMatchObject({ email: 'installer@example.com' });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  // A failed capture (here: a reused code) is logged, never surfaced.
  it('redirects and marks the browser unchanged when the background capture fails', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const kv = makeKv();
    const backgroundCtx = createCtx();
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response('{"reason":"Invalid authorization code"}', { status: 400 }));
    try {
      const res = await worker.fetch(get('https://www.timer.simple-tech.app/oauth/redirect?code=used'), { ...authEnv(), PROFILES: kv }, backgroundCtx);
      await backgroundCtx._settle();

      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/oauth/redirect?welcome=new');
      expect(setCookies(res)[0]).toMatch(APPROVED_SET_COOKIE);
      expect(kv.store.size).toBe(0);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = realFetch;
      errors.mockRestore();
    }
  });

  it('spends no install code when no namespace is bound', async () => {
    const backgroundCtx = createCtx();
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response('{}'));
    try {
      const res = await worker.fetch(get('https://www.timer.simple-tech.app/oauth/redirect?code=abc'), authEnv(), backgroundCtx);
      await backgroundCtx._settle();

      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/oauth/redirect?welcome=new');
      expect(setCookies(res)[0]).toMatch(APPROVED_SET_COOKIE);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('serves the SPA for a state nobody signed, and does not treat it as an install', async () => {
    const backgroundCtx = createCtx();
    const res = await worker.fetch(get('https://www.timer.simple-tech.app/oauth/redirect?code=abc&state=forged.sig'), { ...authEnv(), PROFILES: makeKv() }, backgroundCtx);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-asset-path')).toBe('/index.html');
    expect(backgroundCtx.pending()).toBe(0);
  });

  // Production, 2026-12-20: Allow clicked five hours after the start landed on
  // the install page, signed out. A signed sign-in state that has expired now
  // goes back to its page and says so; it is neither a session nor an install.
  it('sends an expired sign-in back to its page with reason=expired, not to the install page', async () => {
    const env = { ...authEnv(), PROFILES: makeKv() };
    const started = await worker.fetch(get('https://www.timer.simple-tech.app/api/auth/zoom/start?returnTo=%2Fclub%2Fadmin'), env, ctx);
    const state = new URL(started.headers.get('location')).searchParams.get('state');

    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200 }));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60 * 60 * 1000);
    try {
      const backgroundCtx = createCtx();
      const res = await worker.fetch(
        get(`https://www.timer.simple-tech.app/oauth/redirect?code=c&state=${encodeURIComponent(state)}`),
        env,
        backgroundCtx
      );
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/club/admin?signin=failed&reason=expired');
      expect(res.headers.get('set-cookie')).not.toMatch(/tt_session=/);
      await backgroundCtx._settle();
      expect(globalThis.fetch.mock.calls.filter(([url]) => String(url).includes('zoom.us'))).toHaveLength(0);
    } finally {
      clock.mockRestore();
      globalThis.fetch = realFetch;
    }
  });

  // A sign-in spends its code once, in the callback, and saves the contact
  // there; the background install capture never runs for it.
  it('starts sign-in from /api/auth/zoom/start and completes it on the callback', async () => {
    const kv = makeKv();
    const env = { ...authEnv(), PROFILES: kv };
    const started = await worker.fetch(get('https://www.timer.simple-tech.app/api/auth/zoom/start?returnTo=%2Ftimer%2Fapp'), env, ctx);
    expect(started.status).toBe(302);
    const location = new URL(started.headers.get('location'));
    expect(location.hostname).toBe('zoom.us');
    const nonce = started.headers.get('set-cookie').match(/tt_oauth=([^;]+)/)[1];
    const state = location.searchParams.get('state');

    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url) =>
      String(url).includes('/oauth/token')
        ? new Response(JSON.stringify({ access_token: 'at' }), { status: 200 })
        : new Response(JSON.stringify({ id: 'zoom-user', email: 'user@example.com' }), { status: 200 })
    );
    try {
      const cb = new Request(`https://www.timer.simple-tech.app/oauth/redirect?code=c&state=${encodeURIComponent(state)}`, {
        headers: { host: 'www.timer.simple-tech.app', cookie: `tt_oauth=${nonce}` },
      });
      const backgroundCtx = createCtx();
      const res = await worker.fetch(cb, env, backgroundCtx);
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/timer/app');
      expect(res.headers.get('set-cookie')).toMatch(/tt_session=/);

      await backgroundCtx._settle();
      expect(JSON.parse(kv.store.get('contact:zoom:zoom-user'))).toMatchObject({ email: 'user@example.com' });
      expect(globalThis.fetch.mock.calls.filter(([url]) => String(url).includes('/oauth/token'))).toHaveLength(1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  // Web sign-in is never dark (worker/auth.js): with pro off the start still
  // sends the browser to Zoom and a signed callback still signs it in. What
  // the account may see afterwards is the flags' business, by uid.
  it('starts and completes sign-in while pro is off', async () => {
    const kv = makeKv();
    const off = { ...authEnv('0'), PROFILES: kv };
    const started = await worker.fetch(get('https://www.timer.simple-tech.app/api/auth/zoom/start?returnTo=%2Fclub%2Fadmin'), off, ctx);
    expect(started.status).toBe(302);
    expect(new URL(started.headers.get('location')).hostname).toBe('zoom.us');
    const state = new URL(started.headers.get('location')).searchParams.get('state');
    const nonce = started.headers.get('set-cookie').match(/tt_oauth=([^;]+)/)[1];

    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url) =>
      String(url).includes('/oauth/token')
        ? new Response(JSON.stringify({ access_token: 'at' }), { status: 200 })
        : new Response(JSON.stringify({ id: 'zoom-user' }), { status: 200 })
    );
    try {
      const cb = new Request(`https://www.timer.simple-tech.app/oauth/redirect?code=c&state=${encodeURIComponent(state)}`, {
        headers: { host: 'www.timer.simple-tech.app', cookie: `tt_oauth=${nonce}` },
      });
      const res = await worker.fetch(cb, off, createCtx());
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/club/admin');
      expect(res.headers.get('set-cookie')).toMatch(/tt_session=/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('routes /account and /billing/* to the SPA shell', async () => {
    for (const path of ['/account', '/billing/success', '/billing/cancel']) {
      const res = await worker.fetch(get(`https://www.timer.simple-tech.app${path}`), makeEnv(['/index.html']), ctx);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-asset-path')).toBe('/index.html');
    }
  });
});

// GitHub issue #96: Zoom drops a user whose approval lapsed on the root of the
// web host. A browser the install landing marked goes to the reconnect page
// instead of the marketing homepage. The rule itself is in reconnect.test.js;
// these prove where it sits among the Worker's other redirects.
describe('a marked browser opening a bare / goes to the reconnect page', () => {
  const MARK = 'tt_approved=1';

  it('302s www / to /reconnect, uncached, before any asset is looked up', async () => {
    const env = makeEnv(['/index.html']);
    const res = await worker.fetch(get('https://www.timer-dev.simple-tech.app/', { cookie: MARK }), env, ctx);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://www.timer-dev.simple-tech.app/reconnect?source=marked_root');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  // The mark the install landing writes is the one the homepage reads.
  it('recognises the browser the install landing just marked', async () => {
    const landing = await worker.fetch(get('https://www.timer.simple-tech.app/oauth/redirect?code=abc'), makeEnv(['/index.html']), createCtx());
    const cookie = setCookies(landing)[0].split(';')[0];

    const res = await worker.fetch(get('https://www.timer.simple-tech.app/', { cookie }), makeEnv(['/index.html']), ctx);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/reconnect?source=marked_root');
  });

  // The apex canonicalizes first, in one hop; www then asks about the mark.
  it('301s a marked apex / to www first', async () => {
    const env = makeEnv(['/index.html']);
    const res = await worker.fetch(get('https://timer-dev.simple-tech.app/', { cookie: MARK }), env, ctx);

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://www.timer-dev.simple-tech.app/');
  });

  it('moves the old timer.toastmusters.com host first, too', async () => {
    const env = { ...makeEnv(['/index.html']), ROOT_ORIGIN: 'https://www.toastmusters.com' };
    const res = await worker.fetch(get('https://www.timer.toastmusters.com/', { cookie: MARK }), env, ctx);

    expect(res.status).toBe(301);
    expect(res.headers.get('location')).toBe('https://www.toastmusters.com/');
  });

  // The zoom.<domain> host is the Zoom app: its / is the sidebar shell, mark
  // or no mark.
  it('leaves the zoom host serving the Zoom shell', async () => {
    const env = makeEnv(['/zoom/index.html']);
    const res = await worker.fetch(get('https://zoom.timer-dev.simple-tech.app/', { cookie: MARK }), env, ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('x-asset-path')).toBe('/zoom/index.html');
    expect(res.headers.get('location')).toBeNull();
  });

  it('serves an unmarked browser the homepage, unchanged', async () => {
    for (const cookie of [undefined, 'tt_session=x.y']) {
      const res = await worker.fetch(get('https://www.timer.simple-tech.app/', { cookie }), makeEnv(['/index.html']), ctx);

      expect(res.status, String(cookie)).toBe(200);
      expect(res.headers.get('x-asset-path')).toBe('/index.html');
      expect(res.headers.get('location')).toBeNull();
      expect(res.headers.get('x-robots-tag')).toBeNull();
    }
  });

  // "Go to the homepage" on the reconnect page is /?home: the Worker remembers
  // the choice and the next bare / is the homepage, not the reconnect page.
  it('remembers a marked browser leaving for the homepage', async () => {
    const env = makeEnv(['/index.html']);
    const first = await worker.fetch(get('https://www.timer.simple-tech.app/?home', { cookie: MARK }), env, ctx);

    expect(first.status).toBe(302);
    expect(first.headers.get('location')).toBe('https://www.timer.simple-tech.app/');
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();

    const cookie = `${MARK}; ${setCookies(first)[0].split(';')[0]}`;
    for (const path of ['/', '/?home']) {
      const res = await worker.fetch(get(`https://www.timer.simple-tech.app${path}`, { cookie }), makeEnv(['/index.html']), ctx);

      expect(res.status, path).toBe(200);
      expect(res.headers.get('x-asset-path')).toBe('/index.html');
      expect(res.headers.get('location')).toBeNull();
    }
  });

  // The next approval clears the dismissal, so the reconnect page comes back.
  it('sends a dismissed browser to the reconnect page again after it re-approves', async () => {
    const landing = await worker.fetch(
      get('https://www.timer.simple-tech.app/oauth/redirect?code=abc', { cookie: `${MARK}; tt_reconnect_dismissed=1` }),
      makeEnv(['/index.html']),
      createCtx()
    );
    expect(setCookies(landing)).toContain('tt_reconnect_dismissed=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax');

    const res = await worker.fetch(get('https://www.timer.simple-tech.app/', { cookie: MARK }), makeEnv(['/index.html']), ctx);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/reconnect?source=marked_root');
  });

  // Marketing links carry ?utm_…: any other query string reaches the homepage.
  it.each(['/?utm_source=newsletter'])('serves a marked browser the homepage at %s', async (path) => {
    const res = await worker.fetch(get(`https://www.timer.simple-tech.app${path}`, { cookie: MARK }), makeEnv(['/index.html']), ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('x-asset-path')).toBe('/index.html');
    expect(res.headers.get('location')).toBeNull();
  });

  // The old web host serves its own homepage beside the main site's. The mark is
  // host-only, so all of this has to happen here: the main site can't read it.
  describe('on the old web host, beside the main site', () => {
    const env = () => ({ ...makeEnv(['/index.html']), ROOT_ORIGIN: 'https://www.toastmusters.com' });

    it('302s a marked / to /reconnect on the old host, not to the main site', async () => {
      const res = await worker.fetch(get('https://www.timer.simple-tech.app/', { cookie: MARK }), env(), ctx);

      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('https://www.timer.simple-tech.app/reconnect?source=marked_root');
    });

    it('serves an unmarked / here', async () => {
      const res = await worker.fetch(get('https://www.timer.simple-tech.app/'), env(), ctx);

      expect(res.status).toBe(200);
      expect(res.headers.get('x-asset-path')).toBe('/index.html');
    });

    // "Go to the homepage": the dismissal is written here, and then a bare / is
    // this host's homepage.
    it('remembers a marked /?home on the old host, then serves / here', async () => {
      const first = await worker.fetch(get('https://www.timer.simple-tech.app/?home', { cookie: MARK }), env(), ctx);

      expect(first.status).toBe(302);
      expect(first.headers.get('location')).toBe('https://www.timer.simple-tech.app/');
      const dismissed = setCookies(first)[0].split(';')[0];
      expect(dismissed).toBe('tt_reconnect_dismissed=1');

      const next = await worker.fetch(get('https://www.timer.simple-tech.app/', { cookie: `${MARK}; ${dismissed}` }), env(), ctx);

      expect(next.status).toBe(200);
      expect(next.headers.get('x-asset-path')).toBe('/index.html');
    });

    it('serves an already dismissed /?home here too', async () => {
      const res = await worker.fetch(get('https://www.timer.simple-tech.app/?home', { cookie: `${MARK}; tt_reconnect_dismissed=1` }), env(), ctx);

      expect(res.status).toBe(200);
      expect(res.headers.get('x-asset-path')).toBe('/index.html');
    });

    it('serves the reconnect page itself on the old host', async () => {
      const res = await worker.fetch(get('https://www.timer.simple-tech.app/reconnect', { cookie: MARK }), env(), ctx);

      expect(res.status).toBe(200);
      expect(res.headers.get('x-asset-path')).toBe('/index.html');
    });
  });

  it('serves the reconnect page itself to a marked browser, with no loop', async () => {
    const res = await worker.fetch(get('https://www.timer.simple-tech.app/reconnect', { cookie: MARK }), makeEnv(['/index.html']), ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('x-asset-path')).toBe('/index.html');
  });
});

describe('zoom launch marker', () => {
  // The real shell, near enough: the marker is injected right after <head>.
  // `/zoom/` answers as well as `/zoom/index.html` because that is what the
  // asset store's html_handling does — and answering it there is what used to
  // let the shell out unmarked.
  function htmlEnv() {
    return {
      ASSETS: {
        fetch: vi.fn((request) => {
          const { pathname } = new URL(request.url);
          if (pathname === '/zoom/support.html') {
            return Promise.resolve(
              new Response('<html><head></head><body>support</body></html>', {
                status: 200,
                headers: { 'content-type': 'text/html', 'x-asset-path': pathname },
              })
            );
          }
          if (pathname !== '/zoom/index.html' && pathname !== '/zoom/') {
            return Promise.resolve(new Response('not found', { status: 404 }));
          }
          return Promise.resolve(
            new Response('<!doctype html>\n<html>\n  <head>\n    <title>t</title>\n  </head>\n  <body></body>\n</html>', {
              status: 200,
              headers: {
                'content-type': 'text/html',
                'x-asset-path': pathname,
                'content-length': '84',
                etag: '"stored-shell"',
              },
            })
          );
        }),
      },
    };
  }

  function zoomRequest(headers = {}) {
    return new Request('https://zoom.timer.simple-tech.app/', {
      headers: { host: 'zoom.timer.simple-tech.app', ...headers },
    });
  }

  it('marks the shell as a Zoom client launch when the app context header is present', async () => {
    const res = await worker.fetch(zoomRequest({ 'x-zoom-app-context': 'opaque-blob' }), htmlEnv(), ctx);

    expect(await res.text()).toContain('<meta name="zoom-launch" content="client">');
  });

  it('marks the shell as a browser launch when the header is absent', async () => {
    const res = await worker.fetch(zoomRequest(), htmlEnv(), ctx);

    expect(await res.text()).toContain('<meta name="zoom-launch" content="browser">');
  });

  it('marks the /zoom path shell too, not just the subdomain', async () => {
    const res = await worker.fetch(
      new Request('https://www.timer.simple-tech.app/zoom/anything', {
        headers: { host: 'www.timer.simple-tech.app', 'x-zoom-app-context': 'opaque-blob' },
      }),
      htmlEnv(),
      ctx
    );

    expect(await res.text()).toContain('<meta name="zoom-launch" content="client">');
  });

  // Regression: the asset store answers "/zoom/" itself, so the marker has to
  // be applied before that lookup, not only in the SPA fallback behind it.
  it('marks the shell even when the asset store can serve the path directly', async () => {
    const res = await worker.fetch(
      new Request('https://www.timer.simple-tech.app/zoom/', {
        headers: { host: 'www.timer.simple-tech.app', 'x-zoom-app-context': 'opaque-blob' },
      }),
      htmlEnv(),
      ctx
    );

    expect(await res.text()).toContain('<meta name="zoom-launch" content="client">');
  });

  // Only the app shell is per-request. The static Zoom pages stay cacheable.
  it('leaves the other Zoom pages unmarked and cacheable', async () => {
    const res = await worker.fetch(
      new Request('https://www.timer.simple-tech.app/zoom/support.html', {
        headers: { host: 'www.timer.simple-tech.app', 'x-zoom-app-context': 'opaque-blob' },
      }),
      { ...htmlEnv(), ZOOM_CLIENT_ID: 'dev-client', WEB_ORIGIN: 'https://www.timer-dev.simple-tech.app' },
      ctx
    );

    const html = await res.text();
    expect(html).not.toContain('zoom-launch');
    expect(html).not.toContain('zoom-install-url');
    expect(res.headers.get('cache-control')).not.toBe('no-store');
  });

  // The "add the app" link has to name the app this Worker belongs to: the dev
  // Worker used to serve a bundle whose build-time link installed production.
  it('stamps the install link for this deployment’s Zoom app', async () => {
    const res = await worker.fetch(zoomRequest({ 'x-zoom-app-context': 'opaque-blob' }), { ...htmlEnv(), ZOOM_CLIENT_ID: 'dev-client', WEB_ORIGIN: 'https://www.timer-dev.simple-tech.app' }, ctx);

    expect(await res.text()).toContain(
      '<meta name="zoom-install-url" content="https://zoom.us/oauth/authorize?response_type=code&amp;client_id=dev-client&amp;redirect_uri=https%3A%2F%2Fwww.timer-dev.simple-tech.app%2Foauth%2Fredirect">'
    );
  });

  // The move to the new address (worker/settings-move.js): the old Zoom host
  // saves the user's settings, the new one restores them.
  it('stamps the settings-move role on the old and new Zoom hosts', async () => {
    const oldShell = await (await worker.fetch(zoomRequest(), htmlEnv(), ctx)).text();
    expect(oldShell).toContain('<meta name="tt-settings-move" content="save">');

    const newShell = await (
      await worker.fetch(
        new Request('https://zoom.timer.toastmusters.com/', { headers: { host: 'zoom.timer.toastmusters.com' } }),
        htmlEnv(),
        ctx
      )
    ).text();
    expect(newShell).toContain('<meta name="tt-settings-move" content="restore">');
  });

  it('leaves the settings-move role out on the /zoom path shell and when the move is off', async () => {
    const pathShell = await (
      await worker.fetch(
        new Request('https://www.timer.simple-tech.app/zoom/', { headers: { host: 'www.timer.simple-tech.app' } }),
        htmlEnv(),
        ctx
      )
    ).text();
    expect(pathShell).not.toContain('tt-settings-move');

    const off = await (await worker.fetch(zoomRequest(), { ...htmlEnv(), ZOOM_SETTINGS_MOVE: '0' }, ctx)).text();
    expect(off).not.toContain('tt-settings-move');
  });

  // No link is better than a wrong one: the app falls back to its build-time
  // value, which is what it always used.
  it('leaves the install link out when the Worker has no OAuth configuration', async () => {
    const res = await worker.fetch(zoomRequest(), htmlEnv(), ctx);

    const html = await res.text();
    expect(html).toContain('zoom-launch');
    expect(html).not.toContain('zoom-install-url');
  });

  it('leaves the rest of the document alone', async () => {
    const res = await worker.fetch(zoomRequest(), htmlEnv(), ctx);
    const html = await res.text();

    expect(html).toContain('<title>t</title>');
    expect(html.startsWith('<!doctype html>')).toBe(true);
  });

  it('refuses to cache the shell, since the marker differs per request', async () => {
    const res = await worker.fetch(zoomRequest(), htmlEnv(), ctx);

    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  // Both headers describe the stored asset, and injecting the marker makes them
  // wrong — a stale content-length is enough to truncate the shell.
  it('drops the stored asset’s length and etag', async () => {
    const res = await worker.fetch(zoomRequest(), htmlEnv(), ctx);

    expect(res.headers.get('content-length')).toBeNull();
    expect(res.headers.get('etag')).toBeNull();
  });

  it('still applies the Zoom CSP to the marked shell', async () => {
    const res = await worker.fetch(zoomRequest(), htmlEnv(), ctx);

    expect(res.headers.get('content-security-policy')).toContain('appssdk.zoom.us');
  });
});

// The backup voting link (#80). Worker-rendered HTML, like /r/<token>: an
// unknown id is a real 404, never the SPA shell, and never indexed.
describe('/vote/<id>', () => {
  it('never serves the SPA shell, and answers an id nobody minted with a real 404', async () => {
    const { PollRoom } = await import('./index.js');
    const { makeDurableObjectNamespace, makeKv: makeFullKv } = await import('./durable-object-fake.js');
    const env = { ...makeEnv(['/index.html', '/404.html']), PROFILES: makeFullKv() };
    env.POLL_ROOM = makeDurableObjectNamespace(PollRoom, () => env);

    const res = await worker.fetch(get('https://www.timer.simple-tech.app/vote/ABCDEFGHJKMNPQRS'), env, ctx);

    expect(res.status).toBe(404);
    expect(res.headers.get('x-asset-path')).toBeNull();
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
    expect(res.headers.get('x-robots-tag') ?? (await res.text())).toMatch(/noindex/);
  });

  it('keeps the poll API reachable from the zoom. host, ahead of host routing', async () => {
    const env = makeEnv(['/zoom/index.html']);

    const res = await worker.fetch(
      new Request('https://zoom.timer.simple-tech.app/api/polls', {
        method: 'POST',
        headers: { host: 'zoom.timer.simple-tech.app', 'content-type': 'application/json' },
        body: JSON.stringify({ ballot: { categories: [] } }),
      }),
      env,
      ctx
    );

    // No session: the poll handler's own answer, not the sidebar app's shell.
    expect(res.status).toBe(401);
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });
});

describe('/api/resend/webhook', () => {
  it('answers a signed delivery where it lands, on the apex too', async () => {
    const { makeKv: makeFullKv } = await import('./durable-object-fake.js');
    const { signResendPayload } = await import('./resend-webhook.js');
    const secret = `whsec_${btoa('routing-resend-key')}`;
    const env = { ...makeEnv(['/index.html']), PROFILES: makeFullKv({ 'contact:zoom:u1': { email: 'one@example.com' } }), RESEND_WEBHOOK_SECRET: secret };
    const body = JSON.stringify({ type: 'email.complained', data: { to: ['one@example.com'], tags: { campaign: 'launch', uid: 'u1' } } });
    const res = await worker.fetch(
      new Request('https://toastmusters.com/api/resend/webhook', {
        method: 'POST',
        headers: { host: 'toastmusters.com', 'cf-visitor': JSON.stringify({ scheme: 'https' }), ...signResendPayload(body, secret, { timestamp: Math.floor(Date.now() / 1000) }) },
        body,
      }),
      env,
      ctx
    );
    expect(res.status).toBe(200);
    expect(env.PROFILES.store.has('optout:zoom:u1')).toBe(true);
  });
});

describe('/api/webhooks/buymeacoffee', () => {
  it('answers a signed delivery where it lands, on the apex too', async () => {
    const { makeKv: makeFullKv } = await import('./durable-object-fake.js');
    const { signBmcPayload } = await import('./bmc-webhook.js');
    const env = { ...makeEnv(['/index.html']), PROFILES: makeFullKv(), BMC_WEBHOOK_SECRET: 'routing-bmc-key' };
    const body = JSON.stringify({ event_id: 1, type: 'donation.created', live_mode: true, created: 1719825600, attempt: 1, data: { id: 98765, amount: 5, currency: 'USD' } });
    const res = await worker.fetch(
      new Request('https://toastmusters.com/api/webhooks/buymeacoffee', {
        method: 'POST',
        headers: { host: 'toastmusters.com', 'cf-visitor': JSON.stringify({ scheme: 'https' }), 'x-signature-sha256': signBmcPayload(body, env.BMC_WEBHOOK_SECRET) },
        body,
      }),
      env,
      ctx
    );
    expect(res.status).toBe(200);
    expect(env.PROFILES.store.has('bmc:donation:98765')).toBe(true);
  });
});

describe('/unsubscribe', () => {
  afterEach(() => vi.restoreAllMocks());

  const SECRET = 'routing-unsubscribe-key';
  const withKv = async (paths = ['/index.html']) => {
    const { makeKv: makeFullKv } = await import('./durable-object-fake.js');
    return { ...makeEnv(paths), PROFILES: makeFullKv(), UNSUBSCRIBE_SIGNING_KEY: SECRET };
  };
  const link = async (origin, uid) => (await import('./unsubscribe.js')).unsubscribeUrl(origin, SECRET, uid);

  it('is a Worker-rendered page with the security headers, never the SPA shell', async () => {
    const env = await withKv();
    const res = await worker.fetch(get(await link('https://www.toastmusters.com', 'u1')), env, ctx);

    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Unsubscribe from Toastmusters Timer emails?');
    expect(res.headers.get('content-security-policy')).toContain("form-action 'self'");
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  });

  it("answers a mail client's one-click POST where it lands: no apex or http redirect drops it", async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const env = await withKv();
    const url = await link('https://toastmusters.com', 'u1');
    const res = await worker.fetch(
      new Request(url, {
        method: 'POST',
        headers: { host: 'toastmusters.com', 'cf-visitor': JSON.stringify({ scheme: 'https' }), 'content-type': 'application/x-www-form-urlencoded' },
        body: 'List-Unsubscribe=One-Click',
      }),
      env,
      ctx
    );

    expect(res.status).toBe(200);
    expect(env.PROFILES.store.has('optout:zoom:u1')).toBe(true);
  });
});
