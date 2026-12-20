import { getSessionToken } from './zoomIdentity';
import { openExternalUrl } from './zoomSdk';

/**
 * Open a page of the website already signed in as this Zoom user.
 *
 * The system browser Zoom opens links in shares no cookie with this webview,
 * so a plain link to the club console or the account page lands signed out.
 * Instead the app asks the Worker for a one-time link (worker/auth-handoff.js):
 * it works once, for a minute, signs the browser in as the uid this app's
 * session carries, and lands on `returnTo`.
 *
 * Anything that stops it (no session yet, web sign-in not released for this
 * user, a slow or failed request) opens the plain link instead, exactly as
 * before, so the click always goes somewhere.
 */

export const HANDOFF_ENDPOINT = '/api/auth/handoff';

/** Past this, the click opens the plain link rather than keep the user waiting. */
export const HANDOFF_TIMEOUT_MS = 4000;

/**
 * Ask the Worker for a signed-in link to `returnTo` (a path on the website).
 *
 * @param {string} returnTo - e.g. '/club/admin'
 * @returns {Promise<{url: string|null, reason: string|null}>} never rejects;
 *   `reason` says why there is no link, for analytics
 */
export async function requestSignedInUrl(
  returnTo,
  { getToken = getSessionToken, fetchImpl = (...args) => fetch(...args), timeoutMs = HANDOFF_TIMEOUT_MS } = {}
) {
  const token = getToken();
  if (!token) return { url: null, reason: 'no_session' };

  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetchImpl(HANDOFF_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ returnTo }),
      signal: controller?.signal,
    });
    // 404 is web sign-in not released for this user; the rest are failures.
    if (!response.ok) return { url: null, reason: response.status === 404 ? 'unavailable' : `status_${response.status}` };
    const body = await response.json().catch(() => null);
    const url = typeof body?.url === 'string' && body.url.startsWith('https://') ? body.url : null;
    return url ? { url, reason: null } : { url: null, reason: 'bad_answer' };
  } catch (error) {
    return { url: null, reason: error?.name === 'AbortError' ? 'timeout' : 'network' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Open `returnTo` on the website, signed in when the Worker allows it, else
 * `fallbackUrl` as a plain link.
 *
 * @param {string} returnTo - path on the website, e.g. '/club/admin'
 * @param {string} fallbackUrl - the absolute URL to open without a hand-off
 * @returns {Promise<{opened: boolean, signedIn: boolean, reason: string|null}>}
 */
export async function openWebPage(returnTo, fallbackUrl, options = {}) {
  const open = options.open ?? openExternalUrl;
  const { url, reason } = await requestSignedInUrl(returnTo, options);
  if (url && (await open(url))) return { opened: true, signedIn: true, reason: null };
  const opened = await open(fallbackUrl);
  return { opened, signedIn: false, reason: url ? 'open_failed' : reason };
}
