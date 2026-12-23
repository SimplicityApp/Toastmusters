import { EMAIL_UPDATES_ENDPOINT, EMAIL_UPDATES_WORDING } from '@toastmaster-timer/shared';
import { trackEvent } from './posthog';
import { getSessionToken } from './zoomIdentity';

/**
 * Where this Zoom account stands on email about the app, as the Worker said
 * (worker/email-updates.js): 'ask', 'on' or 'off', with the sender's mailing
 * address that the question has to show. Null offers nothing: a guest, an
 * account whose address we don't have, or a deployment with no mailing address.
 *
 * Held in memory only. The Worker keeps the answer, so it follows the account
 * to every device and none can disagree with it for longer than one open.
 */

const STATUSES = ['ask', 'on', 'off'];

let current = null;
const listeners = new Set();

/** @returns {{status: 'ask'|'on'|'off', postalAddress: string}|null} */
export const getEmailUpdates = () => current;

export function subscribeEmailUpdates(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Take what the session answered. Anything unexpected offers nothing. */
export function setEmailUpdates(next) {
  current = STATUSES.includes(next?.status) && next.postalAddress ? next : null;
  listeners.forEach((listener) => listener());
}

/**
 * Send the user's answer. Counted in PostHog only once it is saved, as yes or
 * no and never with the address.
 *
 * @param {boolean} on
 * @param {'prompt'|'menu'} source
 * @returns {Promise<boolean>} whether it was saved; never rejects
 */
export async function saveEmailUpdates(on, source) {
  const token = getSessionToken();
  if (!token) return false;
  try {
    const response = await fetch(EMAIL_UPDATES_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(on ? { on: true, wording: EMAIL_UPDATES_WORDING } : { on: false }),
      cache: 'no-store',
    });
    if (!response.ok) return false;
  } catch {
    return false;
  }
  if (current) setEmailUpdates({ ...current, status: on ? 'on' : 'off' });
  trackEvent('email_updates_answered', { answer: on ? 'yes' : 'no', source });
  return true;
}
