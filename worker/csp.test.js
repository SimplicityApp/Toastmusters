import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFileSync(join(repoRoot, relative), 'utf8');

/**
 * Every Content-Security-Policy the app serves, wherever it is defined.
 *
 * Three files, because the policy is set in three places and they have drifted
 * before: the Cloudflare Worker serves it in production, and the two vercel.json
 * files carry their own copies.
 */
function policies() {
  const found = [];
  for (const path of ['worker/index.js', 'vercel.json', 'apps/zoom-app/vercel.json']) {
    const source = read(path);
    // Every policy is a double-quoted string — a JSON value or a JS literal —
    // and contains only single quotes inside ('self', 'unsafe-inline'), so the
    // closing double quote is where it ends. Anchored on default-src, which
    // every one of them opens with.
    for (const match of source.matchAll(/"(default-src[^"]*)"/g)) {
      found.push({ path, policy: match[1] });
    }
  }
  return found;
}

describe('the Content-Security-Policy the app ships', () => {
  it('is defined in every place that serves one', () => {
    // A guard on the test itself: a policy that moved or was renamed would
    // otherwise make every assertion below pass by finding nothing.
    const paths = new Set(policies().map((entry) => entry.path));
    expect(paths).toEqual(
      new Set(['worker/index.js', 'vercel.json', 'apps/zoom-app/vercel.json'])
    );
  });

  it('lets the page display the images the organizer uploads', () => {
    // Uploaded card artwork and the organizer's own background are held as
    // Blobs and shown through object URLs, so an img-src without blob: blocks
    // every one of them. It did, and the symptom was not obviously a CSP
    // problem: fileToCardBlob loads the upload into an Image to re-encode it,
    // the load was refused, and both uploaders reported "That file could not be
    // read as an image" — for files that were perfectly good. Stored images
    // could not be displayed or pushed to the video either, since they reach
    // both through the same object URLs.
    //
    // Not caught by anything else: the dev server sends no CSP at all, so this
    // is invisible until the app is deployed.
    for (const { path, policy } of policies()) {
      const imgSrc = policy.match(/img-src ([^;]*)/)?.[1];
      expect(imgSrc, `img-src missing from the policy in ${path}`).toBeDefined();
      expect(imgSrc, `img-src in ${path} must allow blob:`).toContain('blob:');
    }
  });

  it('lets the club logo load from our own origin', () => {
    // The brand kit's logo is served by the Worker at
    // /api/club-assets/<clubId>/<name> — same origin on every host the apps run
    // on, including zoom.<domain>, since that path is dispatched ahead of host
    // routing. So 'self' is the whole requirement, and naming it here is what
    // stops a future tightening of img-src taking the badge and the branded
    // report header down silently.
    for (const { path, policy } of policies()) {
      const imgSrc = policy.match(/img-src ([^;]*)/)?.[1];
      expect(imgSrc, `img-src in ${path} must allow same-origin images`).toContain("'self'");
    }
  });
});

describe('the Zoom app\'s policy', () => {
  const zoomPolicies = () => policies().filter(({ policy }) => policy.includes('appssdk.zoom.us'));

  it('is found in each file that defines one', () => {
    expect(new Set(zoomPolicies().map((entry) => entry.path))).toEqual(
      new Set(['worker/index.js', 'vercel.json', 'apps/zoom-app/vercel.json'])
    );
  });

  it('lets the page play the break music the organizer adds', () => {
    // An organizer's own tracks are kept in IndexedDB and played through an
    // <audio> element from an object URL. With no media-src the policy falls
    // back to default-src 'self', which refuses blob:, so every track was
    // turned away as "That file can't be played here" — in the real Zoom
    // client only (2026-12-07, timer-sounds TS-12): the dev server and
    // Playwright send no CSP.
    for (const { path, policy } of zoomPolicies()) {
      const mediaSrc = policy.match(/media-src ([^;]*)/)?.[1];
      expect(mediaSrc, `media-src missing from the Zoom policy in ${path}`).toBeDefined();
      expect(mediaSrc, `media-src in ${path} must allow blob:`).toContain('blob:');
      expect(mediaSrc, `media-src in ${path} must allow same-origin audio`).toContain("'self'");
    }
  });
});

describe('the root policy the Worker serves', () => {
  // ROOT_CSP is the first policy in worker/index.js; ZOOM_CSP follows it and
  // deliberately stays stricter, so this reads the root one by name.
  const rootPolicy = read('worker/index.js').match(/const ROOT_CSP =\s*"(default-src[^"]*)"/)?.[1];

  it('is defined', () => {
    expect(rootPolicy).toBeDefined();
  });

  it('lets the shared report page style and illustrate itself', () => {
    // GET /r/<token> is Worker-rendered HTML with an inline <style> block and
    // an <img> of the club's logo from /api/club-assets/ — both same-origin,
    // which is why this phase needed no CSP change at all. Naming it here is
    // what stops a future tightening of style-src taking a page nobody has a
    // dev-server view of down silently: the dev server sends no CSP.
    const styleSrc = rootPolicy.match(/style-src ([^;]*)/)?.[1];
    const imgSrc = rootPolicy.match(/img-src ([^;]*)/)?.[1];
    expect(styleSrc).toContain("'unsafe-inline'");
    expect(imgSrc).toContain("'self'");
  });

  it('lets content pages load their Google Fonts', () => {
    // packages/ui/content-pages.css @imports Inter and Plus Jakarta Sans from
    // fonts.googleapis.com, which then serves the font files from
    // fonts.gstatic.com. A style-src without the first host silently drops the
    // whole stylesheet import; a font-src without the second drops the faces.
    // The dev server sends no CSP, so only production showed the fallback fonts.
    const styleSrc = rootPolicy.match(/style-src ([^;]*)/)?.[1];
    const fontSrc = rootPolicy.match(/font-src ([^;]*)/)?.[1];
    expect(styleSrc, 'style-src missing from ROOT_CSP').toBeDefined();
    expect(fontSrc, 'font-src missing from ROOT_CSP').toBeDefined();
    expect(styleSrc).toContain('https://fonts.googleapis.com');
    expect(fontSrc).toContain('https://fonts.gstatic.com');
  });
});

/**
 * The backup voting page (#80): GET /vote/<id> is Worker-rendered HTML on the
 * www host whose inline script posts the vote to /api/polls/<id>/votes and
 * keeps a device token in localStorage. It must arrive with the root policy,
 * and that policy must allow exactly those two things: inline script and a
 * same-origin fetch. The dev server sends no CSP, so nothing else would catch a
 * page that renders but cannot vote.
 */
describe('the voting page is served under a policy that lets it vote', () => {
  it('answers /vote/<id> with ROOT_CSP: inline script and same-origin connect', async () => {
    const { default: worker, PollRoom } = await import('./index.js');
    const { makeDurableObjectNamespace, makeKv, makeCtx, makeEmptyAssets } = await import('./durable-object-fake.js');
    const { mintSessionToken } = await import('./session-token.js');
    const { entitlementKey } = await import('./entitlements.js');
    const env = {
      PROFILES: makeKv(),
      ASSETS: makeEmptyAssets(),
      SESSION_SIGNING_KEY: 'test-session-signing-key',
      ZOOM_CLIENT_SECRET: 'test-zoom-client-secret',
      ENTITLEMENT_ENFORCE: '1',
      FLAGS_FORCE: '1',
      WEB_ORIGIN: 'https://www.timer.simple-tech.app',
    };
    env.POLL_ROOM = makeDurableObjectNamespace(PollRoom, () => env);
    await env.PROFILES.put(entitlementKey('owner-uid'), JSON.stringify({ status: 'active', currentPeriodEnd: Date.now() + 1e10 }));
    const ctx = makeCtx();

    const created = await worker.fetch(
      new Request('https://www.timer.simple-tech.app/api/polls', {
        method: 'POST',
        headers: {
          host: 'www.timer.simple-tech.app',
          'content-type': 'application/json',
          authorization: `Bearer ${mintSessionToken('owner-uid', 'test-session-signing-key')}`,
        },
        body: JSON.stringify({ ballot: { categories: [{ role: 'Standard Speech', candidates: ['Alice', 'Bob'] }] } }),
      }),
      env,
      ctx
    );
    expect(created.ok).toBe(true);
    const { id } = await created.json();

    const res = await worker.fetch(
      new Request(`https://www.timer.simple-tech.app/vote/${id}`, { headers: { host: 'www.timer.simple-tech.app' } }),
      env,
      ctx
    );
    const policy = res.headers.get('content-security-policy') ?? '';

    expect(res.status).toBe(200);
    expect(policy.match(/script-src ([^;]*)/)?.[1]).toContain("'unsafe-inline'");
    expect(policy.match(/connect-src ([^;]*)/)?.[1]).toContain("'self'");
    expect(policy).toContain("form-action 'self'");
  });
});
