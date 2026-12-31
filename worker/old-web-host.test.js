import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { oldWebHostTarget, withOwnAddress } from './old-web-host.js';

const PROD = { ROOT_ORIGIN: 'https://www.toastmusters.com' };
const DEV = { ROOT_ORIGIN: 'https://www.timer-dev.toastmusters.com' };
const target = (url, env) => oldWebHostTarget(new URL(url), env);

// The pages the old host serves itself, and the file each one is.
const SERVED_FILES = {
  '/': 'index.html',
  '/toastmasters-timer-role-guide': 'public/toastmasters-timer-role-guide.html',
  '/toastmasters-speech-types-and-timing': 'public/toastmasters-speech-types-and-timing.html',
  '/toastmasters-timing-chart': 'public/toastmasters-timing-chart.html',
  '/toastmasters-timer-script': 'public/toastmasters-timer-script.html',
  '/table-topics-timer': 'public/table-topics-timer.html',
  '/toastmasters-speech-contest-timing-rules': 'public/toastmasters-speech-contest-timing-rules.html',
  '/toastmasters-timer-zoom-demo': 'public/toastmasters-timer-zoom-demo.html',
};
const SERVED = Object.keys(SERVED_FILES);
const webFile = (file) => readFileSync(new URL(`../apps/web/${file}`, import.meta.url), 'utf8');

describe('oldWebHostTarget', () => {
  it.each([
    [PROD, 'https://timer.simple-tech.app/tutorials', 'https://www.toastmusters.com/tutorials'],
    [PROD, 'https://www.timer.simple-tech.app/tutorials', 'https://www.toastmusters.com/tutorials'],
    [DEV, 'https://timer-dev.simple-tech.app/tutorials', 'https://www.timer-dev.toastmusters.com/tutorials'],
    [DEV, 'https://www.timer-dev.simple-tech.app/tutorials', 'https://www.timer-dev.toastmusters.com/tutorials'],
  ])('sends a page that moved on each old host to ROOT_ORIGIN (%#)', (env, from, to) => {
    expect(target(from, env)).toBe(to);
  });

  // The homepage and the guides Google ranks on this host stay here.
  it.each(SERVED)('serves %s here, on every old host and with any query', (path) => {
    expect(target(`https://www.timer.simple-tech.app${path}`, PROD)).toBeNull();
    expect(target(`https://timer.simple-tech.app${path}`, PROD)).toBeNull();
    expect(target(`https://www.timer-dev.simple-tech.app${path}`, DEV)).toBeNull();
    expect(target(`https://www.timer.simple-tech.app${path}?utm_source=x`, PROD)).toBeNull();
  });

  it('keeps the query', () => {
    expect(target('https://www.timer.simple-tech.app/tutorials?utm_source=x&ref=y', PROD)).toBe(
      'https://www.toastmusters.com/tutorials?utm_source=x&ref=y'
    );
    expect(target('https://www.timer.simple-tech.app/privacy?lang=fr', PROD)).toBe(
      'https://www.toastmusters.com/privacy?lang=fr'
    );
    expect(target('https://www.timer.simple-tech.app/tabletopics/today/?q=1', PROD)).toBe(
      'https://www.toastmusters.com/tabletopics/today/?q=1'
    );
  });

  // The other guides, the web demo and the Zoom listing's legal pages move.
  it.each([
    ['/how-to-use-zoom-for-toastmasters', '/how-to-use-zoom-for-toastmasters'],
    ['/toastmasters-zoom-timer-backgrounds', '/toastmasters-zoom-timer-backgrounds'],
    ['/best-toastmasters-timer-apps', '/best-toastmasters-timer-apps'],
    ['/toastmasters-timer-demo', '/toastmasters-timer-demo'],
    ['/privacy', '/privacy'],
    ['/support', '/support'],
    ['/terms-of-use', '/terms-of-use'],
    ['/documentation', '/documentation'],
  ])('moves the public page %s to the same path on ROOT_ORIGIN', (path, expected) => {
    expect(target(`https://www.timer.simple-tech.app${path}`, PROD)).toBe(`https://www.toastmusters.com${expected}`);
    expect(target(`https://www.timer-dev.simple-tech.app${path}`, DEV)).toBe(`https://www.timer-dev.toastmusters.com${expected}`);
  });

  // A page is matched, and lands, without its trailing slash.
  it('drops the trailing slash of a page', () => {
    expect(target('https://www.timer.simple-tech.app/best-toastmasters-timer-apps/', PROD)).toBe(
      'https://www.toastmusters.com/best-toastmasters-timer-apps'
    );
    expect(target('https://www.timer.simple-tech.app/privacy/?x=1', PROD)).toBe('https://www.toastmusters.com/privacy?x=1');
  });

  // Everything under /tabletopics moves, and keeps its path exactly: that site
  // is pre-rendered with trailing slashes, so the slash is part of the address.
  it.each([
    ['/tabletopics', '/tabletopics'],
    ['/tabletopics/', '/tabletopics/'],
    ['/tabletopics/topics/', '/tabletopics/topics/'],
    ['/tabletopics/topics', '/tabletopics/topics'],
    ['/tabletopics/assets/index-abc123.js', '/tabletopics/assets/index-abc123.js'],
    ['/tabletopics/sitemap.xml', '/tabletopics/sitemap.xml'],
  ])('moves the Table Topics path %s as it is', (path, expected) => {
    expect(target(`https://www.timer.simple-tech.app${path}`, PROD)).toBe(`https://www.toastmusters.com${expected}`);
    expect(target(`https://timer-dev.simple-tech.app${path}`, DEV)).toBe(`https://www.timer-dev.toastmusters.com${expected}`);
  });

  // Only /tabletopics itself and what is under it; not any path that starts with
  // the same letters.
  it.each(['/tabletopics-old', '/tabletopicsx/', '/table-topics', '/tabletopic/'])(
    'leaves the look-alike path %s alone',
    (path) => {
      expect(target(`https://www.timer.simple-tech.app${path}`, PROD)).toBeNull();
    }
  );

  // The prefix rule sits behind the same guards as the page list.
  it('leaves Table Topics paths alone on other hosts, over http and without ROOT_ORIGIN', () => {
    expect(target('https://zoom.timer.simple-tech.app/tabletopics/', PROD)).toBeNull();
    expect(target('https://www.toastmusters.com/tabletopics/', PROD)).toBeNull();
    expect(target('http://www.timer.simple-tech.app/tabletopics/', PROD)).toBeNull();
    expect(target('https://www.timer.simple-tech.app/tabletopics/', {})).toBeNull();
  });

  it('takes the ROOT_ORIGIN host from env, whichever old host asked', () => {
    expect(target('https://www.timer.simple-tech.app/tutorials', DEV)).toBe('https://www.timer-dev.toastmusters.com/tutorials');
  });

  // zoom.<domain> is the Zoom app's home and www.toastmusters.com is the target
  // itself; neither may ever be sent anywhere by this rule.
  it.each([
    'https://zoom.timer.simple-tech.app/tutorials',
    'https://zoom.timer-dev.simple-tech.app/tutorials',
    'https://www.toastmusters.com/tutorials',
    'https://www.timer.toastmusters.com/tutorials',
    'https://toastmaster-timer.workers.dev/tutorials',
  ])('leaves %s alone', (url) => {
    expect(target(url, PROD)).toBeNull();
  });

  it('leaves look-alike hosts alone', () => {
    expect(target('https://evil-timer.simple-tech.app/tutorials', PROD)).toBeNull();
    expect(target('https://www.timer.simple-tech.app.evil.test/tutorials', PROD)).toBeNull();
    expect(target('https://sub.www.timer.simple-tech.app/tutorials', PROD)).toBeNull();
  });

  // `wrangler dev` rewrites the Host header to the first configured route, so
  // over http every local request looks like the old host.
  it('does nothing over http', () => {
    expect(target('http://www.timer.simple-tech.app/tutorials', PROD)).toBeNull();
    expect(target('http://localhost:8787/tutorials', PROD)).toBeNull();
  });

  it('does nothing without ROOT_ORIGIN', () => {
    expect(target('https://www.timer.simple-tech.app/tutorials', {})).toBeNull();
    expect(target('https://www.timer.simple-tech.app/tutorials', { ROOT_ORIGIN: '' })).toBeNull();
  });

  // The app stays on this host: sign-in, Stripe and the Zoom install all come
  // back to WEB_ORIGIN.
  it.each([
    '/timer/app',
    '/timer',
    '/app',
    '/web',
    '/oauth/redirect',
    '/account',
    '/billing/success',
    '/club/admin',
    '/pro/ABC',
    '/r/ABCDEFGHJKMNPQRS',
    '/api/stats',
    '/zoom/',
    '/zoom/privacy.html',
    '/add-to-zoom',
    '/assets/index.js',
    '/robots.txt',
    '/sitemap.xml',
    '/llms.txt',
    '/404.html',
    '/does-not-exist',
  ])('keeps the path %s on the old host', (path) => {
    expect(target(`https://www.timer.simple-tech.app${path}`, PROD)).toBeNull();
  });
});

describe('withOwnAddress', () => {
  const MAIN = 'https://www.toastmusters.com';
  const OLD = 'https://www.timer.simple-tech.app';
  const page = (body, headers = {}) =>
    new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8', etag: '"stored"', ...headers } });
  const serve = async (url, response, env = PROD) => withOwnAddress(response, new URL(url), env);

  const canonical = (html) => html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
  const ogUrl = (html) => html.match(/<meta property="og:url" content="([^"]+)"/)?.[1];
  const jsonLd = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);

  // The real files: a tag written another way than the pattern expects would
  // keep the main site as its canonical, and Google would drop the copy here.
  it.each(Object.entries(SERVED_FILES))('gives %s this host as its address', async (path, file) => {
    const stored = webFile(file);
    expect(canonical(stored)).toBe(`${MAIN}${path}`);

    const res = await serve(`${OLD}${path}`, page(stored));
    const html = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('etag')).toBeNull();
    expect(canonical(html)).toBe(`${OLD}${path}`);
    expect(ogUrl(html)).toBe(`${OLD}${path}`);
    expect(jsonLd(html).length).toBeGreaterThan(0);
    for (const block of jsonLd(html)) {
      expect(block).not.toContain(MAIN);
      expect(() => JSON.parse(block)).not.toThrow();
    }
  });

  it('leaves the links, the images and the Zoom install link of the page as written', async () => {
    const html = await (await serve(`${OLD}/`, page(webFile('index.html')))).text();

    expect(html).toContain(`redirect_uri=${MAIN}/oauth/redirect`);
    expect(html).toContain(`${MAIN}/tabletopics/`);
    expect(html).toContain(`<meta property="og:image" content="${MAIN}/`);
  });

  it('uses the host that asked, so dev names itself', async () => {
    const res = await serve('https://www.timer-dev.simple-tech.app/', page(webFile('index.html')), DEV);

    expect(canonical(await res.text())).toBe('https://www.timer-dev.simple-tech.app/');
  });

  it('lists only the served pages in the sitemap, on this host', async () => {
    const stored = new Response(webFile('public/sitemap.xml'), { headers: { 'content-type': 'application/xml' } });
    const xml = await (await serve(`${OLD}/sitemap.xml`, stored)).text();
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);

    expect(locs.sort()).toEqual(SERVED.map((path) => `${OLD}${path}`).sort());
    expect(xml).toMatch(/^<\?xml[\s\S]*<urlset[\s\S]*<\/urlset>\s*$/);
    expect(xml).not.toContain(MAIN);
  });

  it('names this host\'s sitemap in robots.txt', async () => {
    const stored = new Response(webFile('public/robots.txt'), { headers: { 'content-type': 'text/plain' } });
    const txt = await (await serve(`${OLD}/robots.txt`, stored)).text();

    expect(txt).toContain(`Sitemap: ${OLD}/sitemap.xml`);
    expect(txt).not.toContain(`${MAIN}/sitemap.xml`);
  });

  // Returned as it came: same object, body unread, etag kept.
  it.each([
    ['the main site', `${MAIN}/`, PROD],
    ['the Zoom host', 'https://zoom.timer.simple-tech.app/', PROD],
    ['the Zoom app under /zoom', `${OLD}/zoom/`, PROD],
    ['local http', 'http://www.timer.simple-tech.app/', PROD],
    ['no ROOT_ORIGIN', `${OLD}/`, {}],
  ])('leaves the answer alone on %s', async (_where, url, env) => {
    const response = page(webFile('index.html'));

    expect(await serve(url, response, env)).toBe(response);
  });

  it.each([
    ['a script', new Response(`fetch("${MAIN}/")`, { headers: { 'content-type': 'text/javascript' } })],
    ['a missing page', new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } })],
    ['an unchanged page', new Response(null, { status: 304 })],
  ])('leaves %s alone', async (_what, response) => {
    expect(await serve(`${OLD}/x`, response)).toBe(response);
  });
});
