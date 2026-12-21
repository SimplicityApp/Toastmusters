import crypto from 'node:crypto';
import { verifySessionToken, readBearerToken, mintSessionToken } from './session-token.js';
import { json, notConfigured, methodNotAllowed } from './http.js';
import { flagEnabled } from './flags.js';
// contact.js imports the Zoom round trips from here; the cycle is safe because
// neither module touches the other's exports until a request is handled.
import { saveZoomContact } from './contact.js';
import { capturePostHogEvent } from './posthog.js';
import { ZOOM_AUTHORIZE_URL } from '../packages/shared/appLinks.js';
import { oldWebHostTarget } from './old-web-host.js';

/**
 * Who is calling, and how the web app signs in.
 *
 * Two transports for the same signed session token:
 *  - Bearer header. The Zoom app keeps its token in sessionStorage; the token
 *    was minted from Zoom's encrypted app context, so no sign-in ever happens
 *    inside Zoom.
 *  - HttpOnly cookie. A plain browser has no Zoom context, so the web app signs
 *    in with Zoom (OAuth). The callback below exchanges the code server-side,
 *    reads the user's Zoom id — the same `uid` the app context carries — and
 *    mints the same kind of token into a cookie.
 *
 * One identity namespace, two doors. A subscription bought in Zoom is therefore
 * the same subscription on the web with nothing to link.
 *
 * Neither door sits behind a release flag (owner, 2026-12-20). Sign-in only
 * says who someone is; what they may then see is decided by the flags for
 * that uid. Gating sign-in itself on `pro` made a feature dark for everyone
 * not yet signed in, and so stopped them from signing in to be let in: on
 * launch day "Manage your club" from the Zoom app showed "Page not found".
 * Logout is never gated either, so signing out always works.
 */

export const SESSION_COOKIE = 'tt_session';
const OAUTH_COOKIE = 'tt_oauth';

/** Web sessions live longer than Zoom's 24h: nobody re-mints them on every load. */
export const WEB_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A cookie older than this is re-issued on /api/me, so an active user never expires. */
export const REISSUE_AFTER_MS = 24 * 60 * 60 * 1000;
/**
 * How long a sign-in may take between leaving for Zoom and coming back. An hour,
 * up from ten minutes: Zoom's sign-in and consent screens can sit open in a tab,
 * and the limit adds little security. The state works only with the matching
 * tt_oauth cookie, which is HttpOnly and host-only, and anyone can start a fresh
 * sign-in at any time. A sign-in that comes back later still is not lost: it
 * lands where it was going and says it timed out (handleOAuthCallback). The
 * nonce cookie lives exactly as long as the state.
 */
const STATE_TTL_MS = 60 * 60 * 1000;

const ZOOM_TOKEN_URL = 'https://zoom.us/oauth/token';
const ZOOM_ME_URL = 'https://api.zoom.us/v2/users/me';

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name) continue;
    out[name] = part.slice(eq + 1).trim();
  }
  return out;
}

/**
 * The one template every `tt_` cookie the Worker sets is built from (the
 * "approved before" mark in worker/reconnect.js uses it too), so each of them
 * is host-only by construction.
 */
export function hostOnlyCookie(name, value, maxAgeSec) {
  // No Domain attribute: host-only, so a cookie set on the canonical web host
  // never leaks to the zoom.* host or to a sibling domain.
  return `${name}=${value}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=Lax`;
}

export const sessionCookie = (token, maxAgeSec = Math.floor(WEB_SESSION_TTL_MS / 1000)) =>
  hostOnlyCookie(SESSION_COOKIE, token, maxAgeSec);
export const clearSessionCookie = () => hostOnlyCookie(SESSION_COOKIE, '', 0);
const oauthCookie = (nonce) => hostOnlyCookie(OAUTH_COOKIE, nonce, Math.floor(STATE_TTL_MS / 1000));
const clearOauthCookie = () => hostOnlyCookie(OAUTH_COOKIE, '', 0);

// ---------------------------------------------------------------------------
// Session reading (both transports)
// ---------------------------------------------------------------------------

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Cookie-authenticated requests get the CSRF checks a bearer never needs:
 * SameSite=Lax already stops cross-site fetches from carrying the cookie, and
 * this is the second lock. Sec-Fetch-Site is sent by every current browser;
 * when present it must say same-origin (or none, for a typed URL). Mutations
 * with an Origin header must come from this host.
 */
function passesCsrf(request) {
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  if (SAFE_METHODS.has(request.method)) return true;
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === (request.headers.get('host') || new URL(request.url).host);
  } catch {
    return false;
  }
}

/**
 * @param {Request} request
 * @param {Object} env - SESSION_SIGNING_KEY
 * @returns {{uid: string, exp: number, iat: number|null, via: 'bearer'|'cookie'}|null}
 */
export function readSession(request, env) {
  const bearer = readBearerToken(request);
  if (bearer) {
    const session = verifySessionToken(bearer, env.SESSION_SIGNING_KEY);
    return session ? { ...session, via: 'bearer' } : null;
  }

  const token = parseCookies(request.headers.get('cookie'))[SESSION_COOKIE];
  if (!token) return null;
  if (!passesCsrf(request)) return null;
  const session = verifySessionToken(token, env.SESSION_SIGNING_KEY);
  return session ? { ...session, via: 'cookie' } : null;
}

// ---------------------------------------------------------------------------
// OAuth state
// ---------------------------------------------------------------------------

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const hmac = (data, secret) => crypto.createHmac('sha256', secret).update(data).digest('base64url');

function signState(payload, secret) {
  const encoded = b64url(JSON.stringify(payload));
  return `${encoded}.${hmac(encoded, secret)}`;
}

/**
 * The payload of a state this Worker signed, whether or not it has expired;
 * null for anything else. Only the callback reads an expired one, and only to
 * say the sign-in timed out (handleOAuthCallback): use verifyState otherwise.
 */
function readSignedState(state, secret) {
  if (!state || typeof state !== 'string' || !secret) return null;
  const dot = state.indexOf('.');
  if (dot <= 0 || dot === state.length - 1) return null;
  const encoded = state.slice(0, dot);
  const signature = state.slice(dot + 1);
  const expected = hmac(encoded, secret);
  if (signature.length !== expected.length) return null;
  try {
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  } catch {
    return null;
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload.exp !== 'number') return null;
  if (typeof payload.nonce !== 'string' || !payload.nonce) return null;
  return payload;
}

/** A state this Worker signed that has not expired, or null. */
export function verifyState(state, secret, now = Date.now()) {
  const payload = readSignedState(state, secret);
  return payload && payload.exp > now ? payload : null;
}

const RETURN_BASE = 'https://return.invalid';

/**
 * Only same-site paths: "/timer/app", "/account?x=1". Never a full URL or "//host".
 *
 * Checked the way a browser will read it, not only by its first characters:
 * the URL parser drops tabs and line breaks, so "/\t/evil.test" (a returnTo of
 * "/%09/evil.test") starts with one slash here and resolves to //evil.test
 * there. Any control character or space refuses the value, and so does
 * anything that does not resolve on the same origin.
 */
export function sanitizeReturnTo(value, fallback = '/timer/app') {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) {
    return fallback;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f]/.test(value)) return fallback;
  try {
    if (new URL(value, RETURN_BASE).origin !== RETURN_BASE) return fallback;
  } catch {
    return fallback;
  }
  return value;
}

/** The query params `failed()` adds to a return URL. */
const SIGNIN_PARAMS = ['signin', 'reason'];

/**
 * A successful sign-in's return path, minus any earlier failure params:
 * "/account?signin=failed&reason=x&tab=1" → "/account?tab=1".
 *
 * Without this a retry started from a failed URL — the header's sign-in link
 * carries `pathname + search` as its `returnTo` — would land back on
 * `?signin=failed` and show the old failure after a sign-in that worked. A path
 * with neither param is returned untouched, so nothing else is re-encoded.
 */
export function withoutSigninParams(returnTo) {
  const url = new URL(returnTo, 'https://return.invalid');
  if (!SIGNIN_PARAMS.some((name) => url.searchParams.has(name))) return returnTo;
  for (const name of SIGNIN_PARAMS) url.searchParams.delete(name);
  return `${url.pathname}${url.search}${url.hash}`;
}

// ---------------------------------------------------------------------------
// Why GET /users/me failed
// ---------------------------------------------------------------------------

/**
 * Scopes that let a user-managed app read GET /v2/users/me: the granular
 * `user:read:user` (and its admin form), or the classic `user:read` (and its
 * admin form) on an older app.
 */
const USER_READ_SCOPES = new Set(['user:read:user', 'user:read:user:admin', 'user:read', 'user:read:admin']);

/**
 * Whether the token response's `scope` shows the user-read permission missing.
 *
 * True only when Zoom sent `scope` as a string and it names none of the
 * user-read scopes. An absent or non-string `scope` is "unknown", not
 * "missing": Zoom documents the field, but one report says it can lag a
 * Marketplace change, so it is never trusted on its own to block a sign-in.
 *
 * @param {unknown} scope - the token response's space-separated `scope`
 * @returns {boolean}
 */
export function tokenLacksUserRead(scope) {
  if (typeof scope !== 'string') return false;
  return !scope.split(/[\s,]+/).some((s) => USER_READ_SCOPES.has(s));
}

/**
 * Tell a missing permission apart from a bad token or an outage, after
 * GET /v2/users/me answered non-2xx.
 *
 * Two independent signals, either one is enough:
 *  - the token's granted `scope` names no user-read scope (tokenLacksUserRead);
 *  - Zoom's error says so: `code: 4711`, or (for the rare `code: 104`) a message
 *    containing "does not contain scope".
 * A bad or expired token is 401 / code 124 and matches neither.
 *
 * Logs the status, Zoom's code and which signal fired — never the token —
 * so production logs show what a scope-less token really returns.
 *
 * Never throws: an unreadable body counts as "no code".
 *
 * @param {Response} meRes - the failed /users/me response
 * @param {unknown} grantedScope - the token response's `scope`
 * @returns {Promise<{reason: 'scope_not_granted'|'profile',
 *   details: {zoom_status: number|null, zoom_code: number|string|null,
 *   scope_signal?: 'token_scope'|'error_code'|'both'}}>}
 */
export async function classifyProfileFailure(meRes, grantedScope) {
  let body = null;
  try {
    body = await meRes.json();
  } catch {
    body = null;
  }
  const code = body && typeof body === 'object' && body.code != null ? body.code : null;
  const message = body && typeof body === 'object' && typeof body.message === 'string' ? body.message : '';

  const byToken = tokenLacksUserRead(grantedScope);
  const byError = Number(code) === 4711 || /does not contain scope/i.test(message);

  const status = typeof meRes?.status === 'number' ? meRes.status : null;
  const signals = [byToken && 'token-scope', byError && 'error-code'].filter(Boolean);
  console.error('Zoom users/me failed:', status, code ?? '-', signals.join(',') || 'no-scope-signal');

  const details = { zoom_status: status, zoom_code: code };
  if (!byToken && !byError) return { reason: 'profile', details };
  details.scope_signal = byToken && byError ? 'both' : byToken ? 'token_scope' : 'error_code';
  return { reason: 'scope_not_granted', details };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

function redirect(location, cookies = []) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'private, no-store' });
  for (const c of cookies) headers.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers });
}

/**
 * The Zoom OAuth authorize URL for this deployment: the app whose client id
 * the Worker holds, sending the browser back to WEB_ORIGIN. Sign-in appends a
 * state to it; the Zoom shell stamps it plain as the "add the app" link, so the
 * in-app reconnect button and the OAuth callback always name the same app.
 * They did not: the dev Worker served a bundle whose build-time link installed
 * production.
 *
 * @returns {URL|null} Null when the Worker is not configured for OAuth.
 */
export function zoomAuthorizeUrl(env) {
  if (!env.ZOOM_CLIENT_ID || !env.WEB_ORIGIN) return null;
  const authorize = new URL(ZOOM_AUTHORIZE_URL);
  authorize.searchParams.set('response_type', 'code');
  authorize.searchParams.set('client_id', env.ZOOM_CLIENT_ID);
  authorize.searchParams.set('redirect_uri', `${env.WEB_ORIGIN}/oauth/redirect`);
  return authorize;
}

/**
 * Where a sign-in must be started from, when it was not started there.
 *
 * The nonce cookie below is host-only, and the callback always lands on
 * WEB_ORIGIN — so a sign-in begun on any other host this Worker serves (the
 * apex, or the other domain) sets its cookie somewhere the callback will never
 * read it, and comes back as a state mismatch. Handing the start to the
 * canonical host first mints the cookie where it is spent.
 *
 * Skipped on http, for the reason the apex redirect in index.js skips it:
 * `wrangler dev` rewrites the Host header to the first configured route, so a
 * host comparison would bounce every local request at production.
 *
 * @returns {string|null} the canonical start URL, or null when already there
 */
function canonicalStartUrl(url, env, returnTo) {
  if (url.protocol !== 'https:') return null;
  let canonicalHost;
  try {
    canonicalHost = new URL(env.WEB_ORIGIN).host;
  } catch {
    return null;
  }
  if (url.host === canonicalHost) return null;

  const target = new URL('/api/auth/zoom/start', env.WEB_ORIGIN);
  target.searchParams.set('returnTo', returnTo);
  return target.toString();
}

/**
 * Whether Pro is released for this caller, for a gate that may run before
 * anyone has signed in (the doors into a club, worker/club.js; never sign-in
 * itself).
 *
 * By uid when a session rides along (a Zoom app bearer, or a web cookie), the
 * same way /api/me?flags=1 asked when it decided what to show; otherwise the
 * anonymous position, which is what a signed-out browser, a guest device or a
 * mailed link gets.
 */
export async function proReleased(request, env, ctx) {
  const uid = readSession(request, env)?.uid ?? null;
  return flagEnabled(env, 'pro', { uid }, ctx);
}

/**
 * GET /api/auth/zoom/start?returnTo=/app — send the browser to Zoom.
 *
 * The state is signed and carries a nonce that is also set as a short-lived
 * cookie, so the callback can prove the browser that comes back is the one
 * that left. The redirect URI is always WEB_ORIGIN: that is the one registered
 * with Zoom, so sign-in always lands (and sets its cookie) on the canonical
 * web host, whichever host the user started from — which is exactly why the
 * start has to happen there too.
 *
 * @returns {Promise<Response>}
 */
export async function handleAuthStart(request, url, env, { now = Date.now() } = {}) {
  if (request.method !== 'GET') return methodNotAllowed();
  if (!env.ZOOM_CLIENT_ID || !env.WEB_ORIGIN) return notConfigured('Sign in with Zoom');
  if (!env.SESSION_SIGNING_KEY) return notConfigured('Sign in with Zoom (signing key)');

  const returnTo = sanitizeReturnTo(url.searchParams.get('returnTo'));

  // No cookie is set here: this host is not the one that will read it.
  const canonical = canonicalStartUrl(url, env, returnTo);
  if (canonical) return redirect(canonical);

  const nonce = b64url(crypto.randomBytes(16));
  const state = signState({ nonce, purpose: 'signin', returnTo, iat: now, exp: now + STATE_TTL_MS }, env.SESSION_SIGNING_KEY);

  const authorize = zoomAuthorizeUrl(env);
  authorize.searchParams.set('state', state);

  return redirect(authorize.toString(), [oauthCookie(nonce)]);
}

// ---------------------------------------------------------------------------
// Zoom OAuth round trips (shared by sign-in and the contact capture doors)
// ---------------------------------------------------------------------------

// The Zoom app's own hosts, old and new domain, prod and dev:
// zoom.timer.simple-tech.app, zoom.timer.toastmusters.com and their -dev twins.
const ZOOM_APP_HOST = /^zoom\.timer(-dev)?\.(simple-tech\.app|toastmusters\.com)$/;

/**
 * The redirect URI for exchanging an in-client authorize code: the Home URL
 * the app was loaded from.
 *
 * Zoom binds a code from zoomSdk.authorize() to the app's Home URL, and the app
 * calls the Worker on that same origin (POST /api/zoom/contact,
 * POST /api/polls/zoom). So the request's host is the Home URL the code was
 * issued for. That is what lets a Home URL change in the Marketplace (the move
 * to toastmusters.com, live the moment Zoom approves it) go through without a
 * deploy at the same instant: both the old and the new host exchange their own
 * codes. Only this app's zoom hosts count, over https and never across dev and
 * production; anything else (tests, local dev, another host) gets
 * ZOOM_APP_HOME_URL as before.
 *
 * @param {Request} request
 * @param {{ZOOM_APP_HOME_URL?: string}} env
 * @returns {string|undefined}
 */
export function zoomAppHomeUrl(request, env) {
  const configured = env.ZOOM_APP_HOME_URL;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return configured;
  }
  const match = url.protocol === 'https:' ? ZOOM_APP_HOST.exec(url.hostname) : null;
  if (!match) return configured;
  let configuredMatch = null;
  try {
    configuredMatch = ZOOM_APP_HOST.exec(new URL(configured).hostname);
  } catch {
    configuredMatch = null;
  }
  // A dev Worker answers only for dev hosts, and production for its own.
  if (configuredMatch && Boolean(configuredMatch[1]) !== Boolean(match[1])) return configured;
  return url.origin;
}

const MAX_REDIRECT_URI_LENGTH = 512;

/**
 * The redirect_uri to exchange an in-client authorize code with.
 *
 * Zoom's token endpoint wants back the exact string the code was issued for,
 * and for zoomSdk.authorize() its docs do not say which one that is. On
 * 2026-12-10 the dev client answered 400 to the bare origin
 * (zoomAppHomeUrl). Zoom's own Zoom Apps sample exchanges with the page's
 * window.location.href, and onAuthorized carries Zoom's own echo in
 * `redirectUri`. So the app sends that echo (or its address) along with the
 * code, and this uses it verbatim when it is https on one of the app's Zoom
 * hosts and of the same dev/production kind as this Worker; anything else
 * falls back to zoomAppHomeUrl. It is only compared by Zoom, never redirected
 * to.
 *
 * @param {Request} request
 * @param {{ZOOM_APP_HOME_URL?: string}} env
 * @param {unknown} claimed - the redirectUri the app sent, if any
 * @returns {string|undefined}
 */
export function inClientRedirectUri(request, env, claimed) {
  const fallback = zoomAppHomeUrl(request, env);
  if (typeof claimed !== 'string' || !claimed || claimed.length > MAX_REDIRECT_URI_LENGTH) return fallback;
  let url;
  try {
    url = new URL(claimed);
  } catch {
    return fallback;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return fallback;
  const match = ZOOM_APP_HOST.exec(url.hostname);
  if (!match) return fallback;
  let fallbackMatch = null;
  try {
    fallbackMatch = ZOOM_APP_HOST.exec(new URL(fallback).hostname);
  } catch {
    fallbackMatch = null;
  }
  if (fallbackMatch && Boolean(fallbackMatch[1]) !== Boolean(match[1])) return fallback;
  return claimed;
}

/**
 * Zoom's own words for a refused token request, for the log: its `error` and
 * `reason` fields ("invalid_request: Invalid redirect"), never anything else
 * from the body. Never throws.
 *
 * @param {Response} response
 * @returns {Promise<string>}
 */
async function zoomTokenErrorReason(response) {
  let text;
  try {
    text = await response.text();
  } catch {
    return 'no body';
  }
  try {
    const body = JSON.parse(String(text).slice(0, 2000));
    const parts = [body?.error, body?.reason].filter((part) => typeof part === 'string' && part);
    return parts.length ? parts.join(': ').slice(0, 200) : 'no reason given';
  } catch {
    return 'not JSON';
  }
}

/**
 * Spend a Zoom authorization code at the token endpoint.
 *
 * Shared by every door that receives a code: the web sign-in callback, and the
 * contact capture paths in worker/contact.js. They differ only in the
 * redirect URI Zoom expects back (it must be the one the code was issued for)
 * and, for the in-client flow, the PKCE verifier.
 *
 * A non-2xx answer or a body with no access token is `ok: false`. A network
 * failure or an unparseable body throws, so each caller keeps its own
 * reason for it (the sign-in callback reports it as `network`).
 *
 * @param {Object} env - ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET
 * @param {string} code
 * @param {string} redirectUri
 * The refresh token is dropped unless `returnRefreshToken` asks for it: only
 * the native Zoom poll (polls-zoom.js) keeps one, briefly and encrypted.
 *
 * @param {{codeVerifier?: string, returnRefreshToken?: boolean, fetchImpl?: typeof fetch}} [options]
 * @returns {Promise<{ok: boolean, accessToken: string|null, status: number, scope: string|null,
 *   refreshToken?: string|null}>}
 */
export async function exchangeZoomCode(env, code, redirectUri, { codeVerifier, returnRefreshToken = false, fetchImpl = fetch } = {}) {
  const basic = Buffer.from(`${env.ZOOM_CLIENT_ID}:${env.ZOOM_CLIENT_SECRET}`).toString('base64');
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });
  if (codeVerifier) form.set('code_verifier', codeVerifier);

  const tokenRes = await fetchImpl(ZOOM_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });
  if (!tokenRes.ok) {
    console.error('Zoom token exchange failed:', tokenRes.status, await zoomTokenErrorReason(tokenRes));
    return { ok: false, accessToken: null, status: tokenRes.status };
  }
  const tokens = await tokenRes.json();
  const accessToken = typeof tokens?.access_token === 'string' && tokens.access_token ? tokens.access_token : null;
  const scope = typeof tokens?.scope === 'string' ? tokens.scope : null;
  const result = { ok: Boolean(accessToken), accessToken, status: tokenRes.status, scope };
  if (returnRefreshToken) result.refreshToken = typeof tokens?.refresh_token === 'string' ? tokens.refresh_token : null;
  return result;
}

/**
 * GET /v2/users/me with a freshly exchanged access token.
 *
 * Returns the whole body: the caller decides what to keep. A non-2xx answer is
 * `ok: false`; a network failure or an unparseable body throws.
 *
 * @param {string} accessToken
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ok: boolean, me: Object|null, status: number, response?: Response}>}
 */
export async function fetchZoomMe(accessToken, fetchImpl = fetch) {
  const meRes = await fetchImpl(ZOOM_ME_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!meRes.ok) {
    // 400/401 here almost always means the app lacks the user:read scope.
    console.error('Zoom users/me failed:', meRes.status);
    // The unread response rides along, so the sign-in callback can tell a
    // missing scope from a bad token (classifyProfileFailure).
    return { ok: false, me: null, status: meRes.status, response: meRes };
  }
  return { ok: true, me: await meRes.json(), status: meRes.status };
}

/**
 * GET /oauth/redirect?code=…&state=… — Zoom sent the browser back.
 *
 * Returns null when this is not a sign-in (no state, or one we did not sign):
 * the Marketplace "Add" install flow uses the same redirect URI with no state,
 * and must keep landing on the SPA's install-success page. A session is never
 * set without a valid state; otherwise an attacker could complete an install
 * with their own code and log the victim's browser in as them.
 *
 * A sign-in state that we signed but that has expired is still a sign-in: the
 * user left Zoom's consent screen open too long (on 2026-12-20 the owner
 * clicked Allow five hours later and landed, signed out and told nothing, on
 * the install page). It goes back to where it was going with
 * `reason=expired`, and the page offers Sign in with Zoom again, which skips
 * the consent Zoom already has. It never signs in: its nonce cookie expired
 * with it, so nothing proves this browser started it, and the code is never
 * spent. The return path is read only after the signature checks out, and is
 * sanitized like any other.
 *
 * Every callback that gets past those checks records exactly one outcome to
 * PostHog — `web_signin_succeeded` or `web_signin_failed` with its reason — so
 * the two together are every sign-in that reached Zoom's callback. A missing
 * permission also records `zoom_scope_not_granted`. The events are person-less
 * counters (a failed sign-in never learns the Zoom id) and run under
 * `ctx.waitUntil`, so the redirect never waits on PostHog.
 *
 * @returns {Promise<Response|null>}
 */
export async function handleOAuthCallback(request, url, env, { fetchImpl = fetch, now = Date.now(), ctx } = {}) {
  const state = url.searchParams.get('state');
  if (!state) return null;
  const payload = readSignedState(state, env.SESSION_SIGNING_KEY);
  if (!payload || payload.purpose !== 'signin') return null;

  let returnTo = sanitizeReturnTo(payload.returnTo);
  const origin = env.WEB_ORIGIN || url.origin;
  // A page that has moved off WEB_ORIGIN (worker/old-web-host.js) would 301 to a
  // host that never saw the session cookie set below, and the user would look
  // signed out. Land on the account page instead: it stays on this host, and it
  // shows the user they are signed in without opening the web timer they never
  // asked for. Switches itself off if WEB_ORIGIN moves: the helper then answers
  // null for it.
  if (oldWebHostTarget(new URL(returnTo, origin), env)) returnTo = '/account';
  // One id per attempt until the Zoom id is known; a success overrides it with
  // the same `zoom:<uid>` the clients identify as.
  const track = async (event, { distinct_id = `signin:${payload.nonce}`, ...props } = {}) => {
    const capture = capturePostHogEvent(
      env,
      event,
      { distinct_id, $process_person_profile: false, surface: 'web', ...props },
      { fetchImpl }
    );
    if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(capture);
    else await capture;
  };

  const failed = async (reason, details = {}) => {
    await track('web_signin_failed', { reason, ...details });
    if (reason === 'scope_not_granted') await track('zoom_scope_not_granted', details);
    const target = new URL(returnTo, origin);
    target.searchParams.set('signin', 'failed');
    target.searchParams.set('reason', reason);
    return redirect(target.toString(), [clearOauthCookie()]);
  };

  const succeeded = async (uid, session) => {
    await track('web_signin_succeeded', { distinct_id: `zoom:${uid}` });
    return redirect(new URL(withoutSigninParams(returnTo), origin).toString(), [
      sessionCookie(session),
      clearOauthCookie(),
    ]);
  };

  // Before the nonce check: the nonce cookie expires with the state, so an
  // expired sign-in would otherwise read as a mismatch.
  if (payload.exp <= now) {
    const startedAt = typeof payload.iat === 'number' ? payload.iat : null;
    return failed('expired', startedAt === null ? {} : { age_seconds: Math.max(0, Math.round((now - startedAt) / 1000)) });
  }

  const nonce = parseCookies(request.headers.get('cookie'))[OAUTH_COOKIE];
  if (!nonce || nonce !== payload.nonce) return failed('state_mismatch');

  const code = url.searchParams.get('code');
  if (!code) return failed(url.searchParams.get('error') === 'access_denied' ? 'denied' : 'no_code');
  if (!env.ZOOM_CLIENT_ID || !env.ZOOM_CLIENT_SECRET) return failed('not_configured');

  try {
    const tokens = await exchangeZoomCode(env, code, `${origin}/oauth/redirect`, { fetchImpl });
    if (!tokens.ok) return failed('exchange', tokens.status >= 300 ? { zoom_status: tokens.status } : {});

    // Always asked, whatever `tokens.scope` says: a profile read that works
    // signs the user in. The scope only helps explain a read that fails.
    const profile = await fetchZoomMe(tokens.accessToken, fetchImpl);
    if (!profile.ok) {
      const { reason, details } = await classifyProfileFailure(profile.response, tokens.scope);
      return failed(reason, details);
    }
    const { me } = profile;
    const uid = typeof me?.id === 'string' && me.id ? me.id : null;
    if (!uid) return failed('profile');

    // Keep the email and name Zoom just told us (worker/contact.js). Awaited
    // so the result is settled before the redirect, but best-effort: a KV
    // hiccup must never cost the user their sign-in.
    await saveZoomContact(env, uid, me, now).catch((error) =>
      console.error('Failed to save Zoom contact for', uid, error?.message || error));

    // The Zoom access/refresh tokens are dropped here on purpose: nothing calls
    // Zoom on the user's behalf later, and not storing them is less to protect.
    const session = mintSessionToken(uid, env.SESSION_SIGNING_KEY, now, WEB_SESSION_TTL_MS);
    if (!session) return failed('session');

    return succeeded(uid, session);
  } catch (error) {
    console.error('Sign in with Zoom failed:', error?.message || error);
    return failed('network');
  }
}

/** POST /api/auth/logout — forget the web session. */
export function handleLogout(request) {
  if (request.method !== 'POST') return methodNotAllowed();
  return json({ signedOut: true }, 200, { 'Set-Cookie': clearSessionCookie() });
}
