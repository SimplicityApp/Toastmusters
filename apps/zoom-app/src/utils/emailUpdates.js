import { EMAIL_UPDATES_ENDPOINT, EMAIL_UPDATES_WORDING } from '@toastmaster-timer/shared';
import { trackEvent } from './posthog';
import { getSessionToken } from './zoomIdentity';

/**
 * Where this Zoom account stands on email about the app, as the Worker said
 * (worker/email-updates.js): 'ask' (never answered), 'on' or 'off', with the
 * sender's mailing address that Learn more has to show. Null offers nothing: a guest, an
 * account whose address we don't have, or no mailing address to ask with. 'on'
 * needs none, so a yes can always be taken back.
 *
 * Held in memory only. The Worker keeps the answer, so it follows the account
 * to every device and none can disagree with it for longer than one open.
 */

const STATUSES = ['ask', 'on', 'off'];

// A dead connection fails here, not whenever the webview gives up: until then
// the switch shows an answer nobody has.
const SAVE_TIMEOUT_MS = 8000;

let current = null;
const listeners = new Set();

/** @returns {{status: 'ask'|'on'|'off', postalAddress: string|null}|null} */
export const getEmailUpdates = () => current;

export function subscribeEmailUpdates(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Device-local: the Feedback menu was opened with the switch in it. */
const SEEN_KEY = 'toastmaster_email_switch_seen';

export function wasEmailSwitchSeen() {
  try {
    return localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    // Storage refused: no dot, rather than one that never goes.
    return true;
  }
}

export function markEmailSwitchSeen() {
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {
    // Storage refused: there was no dot to clear.
  }
}

/** Take what the session answered. Anything unexpected offers nothing. */
export function setEmailUpdates(next) {
  const usable = STATUSES.includes(next?.status) && (next.status === 'on' || next.postalAddress);
  current = usable ? next : null;
  listeners.forEach((listener) => listener());
}

/**
 * Send the user's answer. Counted in PostHog only once it is saved, as yes or
 * no and never with the address.
 *
 * @param {boolean} on
 * @param {'switch'|'learn_more'} source - the switch itself, or the button behind Learn more
 * @returns {Promise<boolean>} true once the Worker says it is saved. False can
 *   also mean only its reply was lost; the next open shows what was kept. Never
 *   rejects.
 */
export async function saveEmailUpdates(on, source) {
  const token = getSessionToken();
  if (!token) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS);
  try {
    const response = await fetch(EMAIL_UPDATES_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(on ? { on: true, wording: EMAIL_UPDATES_WORDING } : { on: false }),
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
  if (current) setEmailUpdates({ ...current, status: on ? 'on' : 'off' });
  trackEvent('email_updates_answered', { answer: on ? 'yes' : 'no', source });
  return true;
}
