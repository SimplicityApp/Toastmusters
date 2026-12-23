import { readSession } from './auth.js';
import { contactKey } from './contact.js';
import { isEmailish } from './email.js';
import { json, methodNotAllowed, notConfigured, unauthorized } from './http.js';
import { optOutKey, recordOptOut } from './unsubscribe.js';
import { EMAIL_UPDATES_WORDINGS } from '../packages/shared/emailUpdates.js';

/**
 * Whether a Zoom user said yes to email about the app.
 *
 *   optin:zoom:<uid>  →  { optedInAt, wording }
 *
 * Written only here, when someone turns on "Email me about new features" in the
 * Zoom app: the date, and the id of the words beside it and behind its Learn
 * more (packages/shared/emailUpdates.js). In
 * PROFILES beside the contact, the opt-out and the send log, and deleted with
 * them on uninstall (worker/user-data.js). A campaign goes only to people with
 * this key (scripts/lib/announce.mjs): our mail provider allows nothing less
 * (docs/EMAIL_ANNOUNCEMENTS.md, "Consent").
 *
 * An opt-out always wins over a yes, so taking a yes back is the opt-out every
 * send already honours, whichever way it came. Saying yes again after an
 * unsubscribe clears that opt-out. One that carries a `reason`, because Resend
 * reported a spam complaint or a dead address, is never cleared here: those
 * people are offered nothing.
 */

export const OPT_IN_PREFIX = 'optin:zoom:';
export const optInKey = (uid) => `${OPT_IN_PREFIX}${uid}`;

const MAX_BODY_LENGTH = 1024;

/** The stored records that decide where this user stands. Rejects when KV does. */
async function readRecords(store, uid) {
  const [contact, optIn, optOut] = await Promise.all([
    store.get(contactKey(uid), 'json'),
    store.get(optInKey(uid), 'json'),
    store.get(optOutKey(uid), 'json'),
  ]);
  return { contact, optIn, optOut };
}

/** 'ask' (never answered), 'on' or 'off', or null when there is nothing to offer this user. */
function statusOf({ contact, optIn, optOut }) {
  if (!isEmailish(contact?.email) || optOut?.reason) return null;
  if (optOut) return 'off';
  return optIn ? 'on' : 'ask';
}

/**
 * What the app may offer this user, for /api/zoom/session. Null offers
 * nothing: no address on file, an address Resend told us to leave alone, or a
 * failed read. Learn more has to show our mailing address, so without one set
 * on this deployment nobody is offered the switch; a yes can still be taken back.
 *
 * @param {Object} env - PROFILES, ANNOUNCE_POSTAL_ADDRESS
 * @param {string} uid
 * @returns {Promise<{status: 'ask'|'on'|'off', postalAddress: string|null}|null>} never rejects
 */
export async function readEmailUpdates(env, uid) {
  const store = env?.PROFILES;
  const postalAddress = env?.ANNOUNCE_POSTAL_ADDRESS?.trim() || null;
  if (!store || !uid) return null;
  try {
    const status = statusOf(await readRecords(store, uid));
    return status === 'on' || (status && postalAddress) ? { status, postalAddress } : null;
  } catch (error) {
    console.error('Failed to read email updates for', uid, error?.message || error);
    return null;
  }
}

async function readAnswer(request) {
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_LENGTH) return null;
    const body = JSON.parse(text);
    if (body?.on === false) return { on: false };
    // Only a real yes to words we know: never a default, never "truthy".
    if (body?.on === true && typeof body.wording === 'string' && Object.hasOwn(EMAIL_UPDATES_WORDINGS, body.wording)) {
      return { on: true, wording: body.wording };
    }
  } catch {
    // Not JSON: the same refusal as any other body we can't read.
  }
  return null;
}

/**
 * POST /api/zoom/email-updates — the user's answer.
 *
 *   Authorization: Bearer <zoom session token>
 *   { on: true, wording } | { on: false }  →  200 { status: 'on' | 'off' }
 *
 * The uid comes from the signed session, never from the body. A yes with
 * nothing to send to, or to an address Resend told us to leave alone, is a 409
 * and records nothing.
 *
 * @param {Request} request
 * @param {Object} env - PROFILES, SESSION_SIGNING_KEY
 * @param {{now?: number}} [options]
 * @returns {Promise<Response>}
 */
export async function handleEmailUpdates(request, env, { now = Date.now() } = {}) {
  if (request.method !== 'POST') return methodNotAllowed();

  const session = readSession(request, env);
  if (!session) return unauthorized();

  const answer = await readAnswer(request);
  if (!answer) return json({ error: 'Bad request' }, 400);
  if (!env.PROFILES) return notConfigured('Email updates');

  const { uid } = session;
  try {
    if (!answer.on) {
      await recordOptOut(env.PROFILES, uid, now);
      return json({ status: 'off' });
    }

    const records = await readRecords(env.PROFILES, uid);
    if (!statusOf(records)) return json({ error: 'unavailable' }, 409);
    await env.PROFILES.put(optInKey(uid), JSON.stringify({ optedInAt: now, wording: answer.wording }));
    // Last, so a failure in between leaves them opted out, never mailed.
    if (records.optOut) await env.PROFILES.delete(optOutKey(uid));
    return json({ status: 'on' });
  } catch (error) {
    console.error('Failed to save the email answer for', uid, error?.message || error);
    return json({ error: 'Could not save' }, 503);
  }
}
