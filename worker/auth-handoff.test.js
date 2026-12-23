import { describe, it, expect, vi, afterEach } from 'vitest';
import worker from './index.js';
import {
  HANDOFF_PATH,
  HANDOFF_TTL_MS,
  handoffKey,
  handoffReturnTo,
  handleHandoffMint,
  handleHandoffSpend,
} from './auth-handoff.js';
import { SESSION_COOKIE, WEB_SESSION_TTL_MS } from './auth.js';
import { mintSessionToken, verifySessionToken } from './session-token.js';
import { POSTHOG_CAPTURE_URL } from './posthog.js';
import { assetsStub } from './test-helpers.js';

/**
 * The Zoom app's signed-in link to the website.
 *
 * What has to hold: only the Zoom app (a bearer) can mint one, for its own uid;
 * the link works once, for a minute, and signs the browser in as that uid and
 * nothing else; it lands only on a path of the web host; a link that no longer
 * works still lands on the page, signed out, with a way to sign in; and no log
 * line ever carries the token.
 */

const SIGNING_KEY = 'test-session-signing-key';
const NOW = 1_800_000_000_000;
const WEB = 'https://www.example.test';
const ZOOM_HOST = 'https://zoom.example.test';

function makeKv() {
  const store = new Map();
  const puts = [];
  return {
    store,
    puts,
    get: async (key, type) => {
      const raw = store.get(key);
      if (raw === undefined) return null;
      return type === 'json' ? JSON.parse(raw) : raw;
    },
    put: async (key, value, options) => {
      puts.push({ key, value, options });
      store.set(key, value);
    },
    delete: async (key) => {
      store.delete(key);
    },
  };
}

function makeEnv(overrides = {}) {
  return {
    SESSION_SIGNING_KEY: SIGNING_KEY,
    WEB_ORIGIN: WEB,
    FLAGS_FORCE: '1',
    PROFILES: makeKv(),
    ...overrides,
  };
}

const bearer = (uid, now = NOW) => `Bearer ${mintSessionToken(uid, SIGNING_KEY, now)}`;

function mintRequest({ uid = 'zoom-user', body = { returnTo: '/club/admin' }, headers = {}, method = 'POST' } = {}) {
  return new Request(`${ZOOM_HOST}${HANDOFF_PATH}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(uid ? { Authorization: bearer(uid) } : {}),
      ...headers,
    },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
}

function spendRequest(url, { cookie, method = 'GET' } = {}) {
  const parsed = new URL(url);
  const headers = { host: parsed.host, 'sec-fetch-site': 'cross-site' };
  if (cookie) headers.cookie = cookie;
  return new Request(url, { method, headers });
}

const setCookies = (res) => res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie')].filter(Boolean);
const sessionFrom = (res) => {
  const line = setCookies(res).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  return line ? line.slice(SESSION_COOKIE.length + 1).split(';')[0] : null;
};

async function mint(env, options = {}) {
  const res = await handleHandoffMint(mintRequest(options), env, { now: options.now ?? NOW });
  return { res, body: await res.json() };
}

async function spend(env, url, { now = NOW + 2000, cookie, method } = {}) {
  return handleHandoffSpend(spendRequest(url, { cookie, method }), new URL(url), env, { now });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('POST /api/auth/handoff (the Zoom app mints a link)', () => {
  it('answers a link on WEB_ORIGIN and stores the uid under the token’s hash for one minute', async () => {
    const env = makeEnv();
    const { res, body } = await mint(env);

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const url = new URL(body.url);
    expect(url.origin).toBe(WEB);
    expect(url.pathname).toBe(HANDOFF_PATH);
    expect(url.searchParams.get('to')).toBe('/club/admin');
    const token = url.searchParams.get('t');
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.expiresAt).toBe(NOW + HANDOFF_TTL_MS);

    const [put] = env.PROFILES.puts;
    expect(put.key).toBe(handoffKey(token));
    // The KV key never contains the token itself.
    expect(put.key).not.toContain(token);
    expect(put.options).toEqual({ expirationTtl: 60 });
    expect(JSON.parse(put.value)).toEqual({
      uid: 'zoom-user',
      returnTo: '/club/admin',
      createdAt: NOW,
      exp: NOW + HANDOFF_TTL_MS,
    });
  });

  it('mints a different token every time', async () => {
    const env = makeEnv();
    const a = new URL((await mint(env)).body.url).searchParams.get('t');
    const b = new URL((await mint(env)).body.url).searchParams.get('t');
    expect(a).not.toBe(b);
  });

  it('refuses a caller with no session, an invalid bearer, or only a web cookie', async () => {
    const env = makeEnv();
    expect((await mint(env, { uid: null })).res.status).toBe(401);

    const forged = await handleHandoffMint(mintRequest({ uid: null, headers: { Authorization: 'Bearer abc.def' } }), env, { now: NOW });
    expect(forged.status).toBe(401);

    // A browser with the cookie must not mint links that sign other browsers in.
    const cookieOnly = new Request(`${WEB}${HANDOFF_PATH}`, {
      method: 'POST',
      headers: {
        cookie: `${SESSION_COOKIE}=${mintSessionToken('web-user', SIGNING_KEY, NOW, WEB_SESSION_TTL_MS)}`,
        'sec-fetch-site': 'same-origin',
      },
      body: '{}',
    });
    expect((await handleHandoffMint(cookieOnly, env, { now: NOW })).status).toBe(401);
    expect(env.PROFILES.puts).toHaveLength(0);
  });

  // Web sign-in is never behind a release flag (worker/auth.js), and this is one.
  it('mints while pro is off, as web sign-in works then too', async () => {
    const env = makeEnv({ FLAGS_FORCE: '0' });
    const { res, body } = await mint(env);
    expect(res.status).toBe(200);
    expect(new URL(body.url).pathname).toBe(HANDOFF_PATH);
    expect(env.PROFILES.puts).toHaveLength(1);
  });

  it('answers 405 to anything but POST', async () => {
    const env = makeEnv();
    const res = await handleHandoffMint(mintRequest({ method: 'GET' }), env, { now: NOW });
    expect(res.status).toBe(405);
  });

  it('says what is missing when the Worker is not set up for it', async () => {
    for (const missing of ['SESSION_SIGNING_KEY', 'WEB_ORIGIN', 'PROFILES']) {
      const env = makeEnv({ [missing]: undefined });
      // Without a signing key no bearer verifies either; the 503 comes first.
      const { res } = await mint(env);
      expect(res.status).toBe(503);
    }
  });

  it('keeps only a path on the web host as the landing page', async () => {
    const env = makeEnv();
    const landing = async (returnTo) => new URL((await mint(env, { body: { returnTo } })).body.url).searchParams.get('to');

    expect(await landing('/pro')).toBe('/pro');
    expect(await landing('/pro/DTSP-7K2QM9')).toBe('/pro/DTSP-7K2QM9');
    expect(await landing('https://evil.test/club/admin')).toBe('/account');
    expect(await landing('//evil.test')).toBe('/account');
    expect(await landing('/\t/evil.test')).toBe('/account');
    expect(await landing(undefined)).toBe('/account');
  });

  it('is rate limited per account, in its own bucket of the activation limiter', async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const env = makeEnv({ CLUB_ACTIVATE_LIMITER: { limit } });
    const { res, body } = await mint(env);
    expect(res.status).toBe(429);
    expect(body).toEqual({ error: 'too_many_attempts' });
    expect(limit).toHaveBeenCalledWith({ key: 'handoff:zoom-user' });
    expect(env.PROFILES.puts).toHaveLength(0);
  });

  it('answers 503 when KV refuses the write, without leaking the token to the log', async () => {
    const env = makeEnv();
    env.PROFILES.put = async () => { throw new Error('KV down'); };
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { res, body } = await mint(env);
    expect(res.status).toBe(503);
    expect(body).toEqual({ error: 'unavailable' });
    expect(logged).toHaveBeenCalled();
  });
});

describe('GET /api/auth/handoff (the browser spends it)', () => {
  it('signs the browser in as the minting uid and lands on the page asked for', async () => {
    const env = makeEnv();
    const { body } = await mint(env);
    const res = await spend(env, body.url);

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(`${WEB}/club/admin`);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');

    const cookie = setCookies(res).find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    // The same cookie "Sign in with Zoom" sets: host-only, HttpOnly, 30 days.
    expect(cookie).toMatch(/; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/);
    expect(cookie).not.toMatch(/Domain=/i);
    const session = verifySessionToken(sessionFrom(res), SIGNING_KEY, NOW + 2000);
    expect(session.uid).toBe('zoom-user');
    expect(session.exp).toBe(NOW + 2000 + WEB_SESSION_TTL_MS);
  });

  it('works once: a second visit is signed out, with a way to sign in', async () => {
    const env = makeEnv();
    const { body } = await mint(env);
    await spend(env, body.url);
    expect(env.PROFILES.store.size).toBe(0);

    const again = await spend(env, body.url);
    expect(again.status).toBe(302);
    expect(again.headers.get('location')).toBe(`${WEB}/club/admin?signin=failed&reason=handoff_expired`);
    expect(sessionFrom(again)).toBeNull();
  });

  it('works for one minute only, and is spent even when it is too late', async () => {
    const env = makeEnv();
    const { body } = await mint(env);
    const late = await spend(env, body.url, { now: NOW + HANDOFF_TTL_MS });
    expect(late.headers.get('location')).toBe(`${WEB}/club/admin?signin=failed&reason=handoff_expired`);
    expect(sessionFrom(late)).toBeNull();
    expect(env.PROFILES.store.size).toBe(0);
  });

  it('treats a made-up or malformed token as not ours, and looks nothing up for a malformed one', async () => {
    const env = makeEnv();
    const get = vi.spyOn(env.PROFILES, 'get');
    const unknown = await spend(env, `${WEB}${HANDOFF_PATH}?t=${'A'.repeat(43)}&to=%2Fpro`);
    expect(unknown.headers.get('location')).toBe(`${WEB}/pro?signin=failed&reason=handoff_expired`);
    expect(get).toHaveBeenCalledTimes(1);

    for (const t of ['', 'short', `${'A'.repeat(42)}=`, 'A'.repeat(44)]) {
      const res = await spend(env, `${WEB}${HANDOFF_PATH}?t=${encodeURIComponent(t)}&to=%2Fpro`);
      expect(res.headers.get('location')).toBe(`${WEB}/pro?signin=failed&reason=handoff_expired`);
    }
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('lands a failed link on /account when `to` is missing or leaves the web host', async () => {
    const env = makeEnv();
    for (const to of ['', 'https://evil.test', '//evil.test', '/\t/evil.test', '/\n/evil.test', '/\\evil.test']) {
      const res = await spend(env, `${WEB}${HANDOFF_PATH}?t=nope&to=${encodeURIComponent(to)}`);
      const location = new URL(res.headers.get('location'));
      expect(location.origin).toBe(WEB);
      expect(location.pathname).toBe('/account');
    }
  });

  it('lands on the page minted for, never the `to` in the URL, when the token works', async () => {
    const env = makeEnv();
    const { body } = await mint(env, { body: { returnTo: '/club/admin' } });
    const tampered = new URL(body.url);
    tampered.searchParams.set('to', '/pro');
    const res = await spend(env, tampered.toString());
    expect(res.headers.get('location')).toBe(`${WEB}/club/admin`);
  });

  it('just lands, with no failure notice, when the browser is already signed in', async () => {
    const env = makeEnv();
    const existing = mintSessionToken('zoom-user', SIGNING_KEY, NOW, WEB_SESSION_TTL_MS);
    const res = await spend(env, `${WEB}${HANDOFF_PATH}?t=${'B'.repeat(43)}&to=%2Fclub%2Fadmin`, {
      cookie: `${SESSION_COOKIE}=${existing}`,
    });
    expect(res.headers.get('location')).toBe(`${WEB}/club/admin`);
    // The cookie it has is left alone.
    expect(sessionFrom(res)).toBeNull();
  });

  it('replaces the session of a browser signed in as someone else', async () => {
    const env = makeEnv();
    const { body } = await mint(env, { uid: 'zoom-user' });
    const other = mintSessionToken('someone-else', SIGNING_KEY, NOW, WEB_SESSION_TTL_MS);
    const res = await spend(env, body.url, { cookie: `${SESSION_COOKIE}=${other}` });
    expect(verifySessionToken(sessionFrom(res), SIGNING_KEY, NOW + 2000).uid).toBe('zoom-user');
  });

  it('does not spend the token on a HEAD (a link checker) or any method but GET', async () => {
    const env = makeEnv();
    const { body } = await mint(env);
    for (const method of ['HEAD', 'PUT', 'DELETE']) {
      const res = await spend(env, body.url, { method });
      expect(res.status).toBe(405);
    }
    expect(env.PROFILES.store.size).toBe(1);
    expect((await spend(env, body.url)).headers.get('location')).toBe(`${WEB}/club/admin`);
  });

  it('moves a request on another host to WEB_ORIGIN without spending the token', async () => {
    const env = makeEnv();
    const { body } = await mint(env);
    const onApex = body.url.replace('https://www.', 'https://');
    const res = await spend(env, onApex);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(body.url);
    expect(sessionFrom(res)).toBeNull();
    expect(env.PROFILES.store.size).toBe(1);
  });

  it('records each outcome to PostHog without the token, and never logs it', async () => {
    const captured = [];
    const fetchImpl = vi.fn(async (url, init) => {
      if (url === POSTHOG_CAPTURE_URL) captured.push(JSON.parse(init.body));
      return new Response('{}');
    });
    const logs = [];
    for (const level of ['log', 'warn', 'error', 'info']) {
      vi.spyOn(console, level).mockImplementation((...args) => logs.push(args.join(' ')));
    }
    const env = makeEnv({ POSTHOG_API_KEY: 'phc_test', FLAGS_FORCE: '1' });
    const { body } = await mint(env);
    const token = new URL(body.url).searchParams.get('t');
    const url = new URL(body.url);

    await handleHandoffSpend(spendRequest(body.url), url, env, { now: NOW + 3000, fetchImpl });
    await handleHandoffSpend(spendRequest(body.url), url, env, { now: NOW + 4000, fetchImpl });

    expect(captured.map((c) => c.event)).toEqual(['web_handoff_succeeded', 'web_handoff_failed']);
    expect(captured[0].properties).toMatchObject({ distinct_id: 'zoom:zoom-user', surface: 'web', via: 'zoom_app', seconds: 3 });
    expect(captured[1].properties).toMatchObject({ reason: 'not_found', signed_in: false, $process_person_profile: false });
    expect(captured[1].properties.distinct_id).toMatch(/^handoff:/);
    expect(JSON.stringify(captured)).not.toContain(token);
    expect(logs.join('\n')).not.toContain(token);
  });

  it('still lands somewhere when the Worker is not set up for it', async () => {
    const env = makeEnv({ PROFILES: undefined });
    const res = await spend(env, `${WEB}${HANDOFF_PATH}?t=${'C'.repeat(43)}&to=%2Fclub%2Fadmin`);
    expect(res.headers.get('location')).toBe(`${WEB}/club/admin?signin=failed&reason=handoff_expired`);
  });
});

describe('handoffReturnTo', () => {
  it('sends a public page that moved off the old web host to the account page', () => {
    const env = { WEB_ORIGIN: 'https://www.timer.simple-tech.app', ROOT_ORIGIN: 'https://www.toastmusters.com' };
    expect(handoffReturnTo('/tutorials', env)).toBe('/account');
    // App routes stay on WEB_ORIGIN, and so does the Pro page.
    expect(handoffReturnTo('/club/admin', env)).toBe('/club/admin');
    expect(handoffReturnTo('/pro', env)).toBe('/pro');
  });
});

describe('through the Worker', () => {
  const routedEnv = (overrides = {}) => ({
    ASSETS: assetsStub(vi.fn, ['/index.html']),
    SESSION_SIGNING_KEY: SIGNING_KEY,
    WEB_ORIGIN: 'https://www.toastmusters.com',
    ROOT_ORIGIN: 'https://www.toastmusters.com',
    FLAGS_FORCE: '1',
    PROFILES: makeKv(),
    ...overrides,
  });
  const ctx = { waitUntil: () => {} };

  it('mints from the Zoom host, follows the apex to www, and signs in there', async () => {
    const env = routedEnv();
    const minted = await worker.fetch(
      new Request(`https://zoom.timer.toastmusters.com${HANDOFF_PATH}`, {
        method: 'POST',
        headers: {
          host: 'zoom.timer.toastmusters.com',
          Authorization: `Bearer ${mintSessionToken('zoom-user', SIGNING_KEY)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ returnTo: '/club/admin' }),
      }),
      env,
      ctx
    );
    expect(minted.status).toBe(200);
    const { url } = await minted.json();
    expect(url.startsWith(`https://www.toastmusters.com${HANDOFF_PATH}?t=`)).toBe(true);

    // What the Zoom app hands openUrl (zoomOpenableUrl): the allow-listed apex.
    const apexUrl = url.replace('https://www.', 'https://');
    const onApex = await worker.fetch(spendRequest(apexUrl), env, ctx);
    expect(onApex.status).toBe(302);
    expect(onApex.headers.get('location')).toBe(url);
    expect(setCookies(onApex)).toEqual([]);

    const onWww = await worker.fetch(spendRequest(url), env, ctx);
    expect(onWww.status).toBe(302);
    expect(onWww.headers.get('location')).toBe('https://www.toastmusters.com/club/admin');
    expect(verifySessionToken(sessionFrom(onWww), SIGNING_KEY).uid).toBe('zoom-user');
  });

  it('mints from the Zoom host while pro is off', async () => {
    const env = routedEnv({ FLAGS_FORCE: '0' });
    const res = await worker.fetch(
      new Request(`https://zoom.timer.toastmusters.com${HANDOFF_PATH}`, {
        method: 'POST',
        headers: { host: 'zoom.timer.toastmusters.com', Authorization: `Bearer ${mintSessionToken('zoom-user', SIGNING_KEY)}` },
        body: '{}',
      }),
      env,
      ctx
    );
    expect(res.status).toBe(200);
  });
});
