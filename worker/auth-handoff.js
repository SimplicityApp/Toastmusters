import crypto from 'node:crypto';
import {
  SESSION_COOKIE,
  WEB_SESSION_TTL_MS,
  parseCookies,
  proReleased,
  readSession,
  sanitizeReturnTo,
  sessionCookie,
} from './auth.js';
import { mintSessionToken, verifySessionToken } from './session-token.js';
import { json, methodNotAllowed, notConfigured, notFound, unauthorized } from './http.js';
import { entitlementStore } from './entitlements.js';
import { capturePostHogEvent } from './posthog.js';
import { oldWebHostTarget } from './old-web-host.js';

/**
 * Signed in on the website from the Zoom app, without signing in again.
 *
 * The Zoom app knows who its user is (the session minted from Zoom's encrypted
 * app context, worker/session.js), but the system browser it opens links in
 * shares nothing with Zoom's webview: no cookie, no storage. So "Manage your
 * club" used to land on a signed-out page, and the user had to sign in with
 * Zoom again (a full OAuth round trip) to see the club they were just looking
 * at in Zoom.
 *
 *   POST /api/auth/handoff  { returnTo }   Zoom app bearer only → { url }
 *   GET  /api/auth/handoff?t=<token>&to=<path>   the browser spends it
 *
 * The POST stores a random token for the caller's uid in KV for one minute and
 * answers the URL to open. The GET spends the token on sight, sets the same
 * web session cookie "Sign in with Zoom" sets (worker/auth.js), and 302s to the
 * page the app asked for. It works once, for a minute, and does nothing else.
 *
 * The URL travels through places this Worker does not control: Zoom's link
 * redirector (marketplace.zoom.us/z/…), the edge's request log and the
 * browser's history. That is why the token is single use and short-lived, why
 * only its SHA-256 is a KV key, and why no log line here ever prints it.
 *
 * A token that is spent, expired or unknown is never a dead end: the browser
 * lands on the page it was going to, signed out, with `?signin=failed&reason=
 * handoff_expired`, which the web app shows as a notice with "Sign in with
 * Zoom" (apps/web/src/utils/signinFailure.js). A browser that is already signed
 * in just lands there.
 *
 * Minting sits behind the `pro` release flag, like the web sign-in it stands
 * in for (handleAuthStart): while web sign-in is dark for a user, the app gets
 * a 404 and opens the plain link instead. Spending is not gated: it can only
 * sign in with a token a gated mint issued.
 */

export const HANDOFF_PATH = '/api/auth/handoff';

/** One minute: long enough for Zoom to open the browser, too short to be worth stealing. */
export const HANDOFF_TTL_MS = 60 * 1000;

/** Where a hand-off lands when the app names no page, or one that does not qualify. */
export const HANDOFF_DEFAULT_PATH = '/account';

/** The `reason` a failed hand-off adds to the page it lands on. */
export const HANDOFF_FAILED_REASON = 'handoff_expired';

/** 32 random bytes as base64url: 43 characters. Anything else is not one of ours. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The KV key for a token: its SHA-256, so a reader of the namespace (the
 * dashboard, a stray `kv key list`) never sees a token it could spend.
 */
export const handoffKey = (token) =>
  `auth-handoff:${crypto.createHash('sha256').update(String(token)).digest('base64url')}`;

export function mintHandoffToken(randomBytes = (n) => crypto.randomBytes(n)) {
  return Buffer.from(randomBytes(32)).toString('base64url');
}

function webOrigin(env) {
  try {
    return new URL(env.WEB_ORIGIN).origin;
  } catch {
    return null;
  }
}

/**
 * The page a hand-off may land on: a path on the web host (sanitizeReturnTo),
 * and not one of the public pages that moved to the main site
 * (worker/old-web-host.js). Those 301 to a host that never sees the cookie set
 * here, so the user would look signed out; the account page shows them they
 * are signed in instead, as the OAuth callback does.
 */
export function handoffReturnTo(value, env) {
  const path = sanitizeReturnTo(value, HANDOFF_DEFAULT_PATH);
  const origin = webOrigin(env);
  if (origin && oldWebHostTarget(new URL(path, origin), env)) return HANDOFF_DEFAULT_PATH;
  return path;
}

/** Shared with activation's limiter, in its own bucket, like the club magic link. */
async function throttled(env, uid) {
  if (!env.CLUB_ACTIVATE_LIMITER?.limit) return false;
  try {
    const { success } = await env.CLUB_ACTIVATE_LIMITER.limit({ key: `handoff:${uid}` });
    return !success;
  } catch {
    // A limiter that is down costs the convenience nothing: the token is still
    // bound to the caller's own uid.
    return false;
  }
}

async function readJsonBody(request) {
  try {
    return (await request.json()) ?? {};
  } catch {
    return {};
  }
}

/**
 * POST /api/auth/handoff — the Zoom app asks for a signed-in link.
 *
 * Only a bearer session counts: that is the Zoom app, whose uid came from
 * Zoom's app context. A browser that already has the cookie has nothing to
 * hand off, and a cookie-only caller must not be able to mint links that sign
 * other browsers in as it.
 *
 * @returns {Promise<Response>} 200 `{ url, expiresAt }`
 */
export async function handleHandoffMint(request, env, { now = Date.now(), ctx } = {}) {
  // First, as for the web sign-in it stands in for: while it is dark the route
  // cannot be told apart from a mistyped URL.
  if (!(await proReleased(request, env, ctx))) {
    console.log('flag off: pro', 'handoff mint');
    return notFound();
  }
  if (request.method !== 'POST') return methodNotAllowed();

  const origin = webOrigin(env);
  const store = entitlementStore(env);
  if (!env.SESSION_SIGNING_KEY || !origin || !store) return notConfigured('Sign-in hand-off');

  const session = readSession(request, env);
  if (!session || session.via !== 'bearer') return unauthorized();

  if (await throttled(env, session.uid)) return json({ error: 'too_many_attempts' }, 429);

  const body = await readJsonBody(request);
  const returnTo = handoffReturnTo(body?.returnTo, env);

  const token = mintHandoffToken();
  const expiresAt = now + HANDOFF_TTL_MS;
  try {
    await store.put(
      handoffKey(token),
      JSON.stringify({ uid: session.uid, returnTo, createdAt: now, exp: expiresAt }),
      // KV's floor is 60 s. The handler checks `exp` itself; this only stops an
      // unspent token from sitting in KV.
      { expirationTtl: Math.ceil(HANDOFF_TTL_MS / 1000) }
    );
  } catch (error) {
    console.error('Sign-in hand-off not stored:', error?.message || error);
    return json({ error: 'unavailable' }, 503);
  }

  const url = new URL(HANDOFF_PATH, origin);
  url.searchParams.set('t', token);
  // Only for the way back when the token no longer works; a spent token lands
  // on the page it was minted for, read from KV.
  url.searchParams.set('to', returnTo);
  return json({ url: url.toString(), expiresAt });
}

function redirect(location, cookies = []) {
  const headers = new Headers({
    Location: location,
    'Cache-Control': 'private, no-store',
    // The token is in this request's URL; nothing after it needs to see it.
    'Referrer-Policy': 'no-referrer',
  });
  for (const value of cookies) headers.append('Set-Cookie', value);
  return new Response(null, { status: 302, headers });
}

/**
 * Where this request should have been sent, when it arrived on another host
 * the Worker serves.
 *
 * The cookie is host-only and has to be set on WEB_ORIGIN. In production the
 * Zoom app opens the link on the apex (packages/shared/appLinks.js
 * zoomOpenableUrl: the allow list names toastmusters.com, not www.), and this
 * route runs ahead of the apex's 301 to www. So it moves the request to the
 * canonical host itself, token untouched, and spends it there. Skipped on http,
 * as canonicalStartUrl in auth.js is: `wrangler dev` rewrites the Host header.
 */
function canonicalUrl(url, origin) {
  if (url.protocol !== 'https:' || !origin) return null;
  const canonical = new URL(origin);
  if (url.host === canonical.host) return null;
  return new URL(`${url.pathname}${url.search}`, canonical).toString();
}

/**
 * GET /api/auth/handoff?t=<token>&to=<path> — spend the token, take the session.
 *
 * Every outcome is a redirect, so the browser always ends up on a page. Each
 * one is recorded to PostHog as `web_handoff_succeeded` or `web_handoff_failed`
 * with its reason, under `ctx.waitUntil` so the redirect never waits.
 *
 * @returns {Promise<Response>}
 */
export async function handleHandoffSpend(request, url, env, { now = Date.now(), ctx, fetchImpl = fetch } = {}) {
  // Not HEAD either: a link checker's HEAD must not spend a token.
  if (request.method !== 'GET') return methodNotAllowed();

  const origin = webOrigin(env) || url.origin;
  const canonical = canonicalUrl(url, webOrigin(env));
  if (canonical) return redirect(canonical);

  const track = async (event, properties) => {
    const capture = capturePostHogEvent(
      env,
      event,
      { $process_person_profile: false, surface: 'web', via: 'zoom_app', ...properties },
      { fetchImpl }
    );
    if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(capture);
    else await capture;
  };

  const fallbackPath = handoffReturnTo(url.searchParams.get('to'), env);

  const failed = async (reason) => {
    // A browser already signed in (on any account) is not sent to sign in: the
    // link most often failed because this same browser spent it a moment ago,
    // a reload or a second tab. A read, not a sign-in, so no CSRF check: the
    // request comes through Zoom's redirector and is cross-site by nature.
    const existing = verifySessionToken(
      parseCookies(request.headers.get('cookie'))[SESSION_COOKIE],
      env.SESSION_SIGNING_KEY,
      now
    );
    await track('web_handoff_failed', {
      distinct_id: existing ? `zoom:${existing.uid}` : `handoff:${crypto.randomUUID()}`,
      reason,
      signed_in: Boolean(existing),
    });
    console.log('Sign-in hand-off failed:', reason, existing ? 'already signed in' : 'signed out');
    const target = new URL(fallbackPath, origin);
    if (!existing) {
      target.searchParams.set('signin', 'failed');
      target.searchParams.set('reason', HANDOFF_FAILED_REASON);
    }
    return redirect(target.toString());
  };

  const store = entitlementStore(env);
  if (!env.SESSION_SIGNING_KEY || !store) return failed('not_configured');

  const token = url.searchParams.get('t');
  if (!token || !TOKEN_PATTERN.test(token)) return failed('malformed');

  const key = handoffKey(token);
  let record = null;
  try {
    record = await store.get(key, 'json');
  } catch {
    record = null;
  }
  if (!record || typeof record.uid !== 'string' || !record.uid) return failed('not_found');

  // Spent on sight, before anything else can fail, as the club magic link is:
  // a link that was looked at is a link that is gone.
  await store.delete(key).catch(() => {});
  if (typeof record.exp !== 'number' || record.exp <= now) return failed('expired');

  const session = mintSessionToken(record.uid, env.SESSION_SIGNING_KEY, now, WEB_SESSION_TTL_MS);
  if (!session) return failed('session');

  await track('web_handoff_succeeded', {
    distinct_id: `zoom:${record.uid}`,
    seconds: typeof record.createdAt === 'number' ? Math.round((now - record.createdAt) / 1000) : null,
  });
  return redirect(new URL(handoffReturnTo(record.returnTo, env), origin).toString(), [sessionCookie(session)]);
}

/** One path, two methods: the Zoom app mints with POST, the browser spends with GET. */
export function handleHandoff(request, url, env, options = {}) {
  if (request.method === 'POST') return handleHandoffMint(request, env, options);
  return handleHandoffSpend(request, url, env, options);
}
