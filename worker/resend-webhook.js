import crypto from 'node:crypto';
import { contactKey } from './contact.js';
import { isEmailish, normalizeEmail } from './email.js';
import { json, methodNotAllowed, notConfigured } from './http.js';
import { capturePostHogEvent, deterministicEventUuid } from './posthog.js';
import { isLinkableUid, recordOptOut } from './unsubscribe.js';

/**
 * POST /api/resend/webhook — Resend telling us what became of an email.
 *
 * Only the announcement email is ours to act on (scripts/lib/announce.mjs): it
 * is tagged with its campaign and the Zoom user id. Someone who marks one as
 * spam, or whose address no longer takes mail, gets the same opt-out key an
 * unsubscribe writes, so every later send skips them. The club admin link goes
 * through the same account without those tags and is left alone here.
 *
 * Resend signs the way Svix does: HMAC-SHA256 over `<id>.<timestamp>.<body>`.
 * It delivers at least once and in no order. Both are harmless: the first
 * opt-out stays, and PostHog keeps one event per delivery id. A failed write
 * answers 500, so Resend tries again.
 */

export const RESEND_WEBHOOK_PATH = '/api/resend/webhook';

// How old a delivery may be, in seconds: a captured one must not work later.
const TOLERANCE_SEC = 300;
const CAMPAIGN_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** What each event means: the reason on the opt-out, and its name in PostHog. */
const EVENTS = {
  'email.complained': { reason: 'complained', name: 'email_complained' },
  'email.bounced': { reason: 'bounced', name: 'email_bounced' },
  // Resend did not even try: the address bounced or complained before, under
  // any mail of this account.
  'email.suppressed': { reason: 'suppressed', name: 'email_suppressed' },
};

const signatureOf = (secret, id, timestamp, rawBody) =>
  crypto
    .createHmac('sha256', Buffer.from(secret.replace(/^whsec_/, ''), 'base64'))
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest();

/**
 * Whether Resend sent exactly this body, lately. Any of the listed signatures
 * may match: there are two while the secret is being changed. Never throws.
 *
 * @param {string} rawBody - as received, before any parsing
 * @param {Headers} headers
 * @param {string} secret - RESEND_WEBHOOK_SECRET, `whsec_…`
 * @param {number} nowSec
 */
export function verifyResendSignature(rawBody, headers, secret, nowSec) {
  const id = headers.get('svix-id');
  const timestamp = headers.get('svix-timestamp');
  if (!id || !/^\d{1,12}$/.test(timestamp ?? '') || Math.abs(nowSec - Number(timestamp)) > TOLERANCE_SEC) return false;
  const expected = signatureOf(secret, id, timestamp, rawBody);
  return (headers.get('svix-signature') ?? '').split(' ').some((entry) => {
    const [version, value] = entry.split(',');
    const given = Buffer.from(value ?? '', 'base64');
    return version === 'v1' && given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

/** The headers of a delivery Resend would sign. For tests. */
export function signResendPayload(rawBody, secret, { id = 'msg_1', timestamp }) {
  return {
    'svix-id': id,
    'svix-timestamp': String(timestamp),
    'svix-signature': `v1,${signatureOf(secret, id, timestamp, rawBody).toString('base64')}`,
  };
}

/** A full mailbox or a busy server passes; only a lasting failure ends the mail. */
const isLasting = (event) => event.type !== 'email.bounced' || event.data.bounce?.type === 'Permanent';

/** Whether the address in the event is still the one we would write to. */
function isCurrentAddress(contact, to) {
  const addresses = (Array.isArray(to) ? to : [to]).filter(isEmailish).map(normalizeEmail);
  return isEmailish(contact.email) && addresses.includes(normalizeEmail(contact.email));
}

/**
 * @param {Request} request
 * @param {Object} env - PROFILES, RESEND_WEBHOOK_SECRET, POSTHOG_API_KEY
 * @param {{now?: number, ctx?: ExecutionContext, fetchImpl?: typeof fetch}} [deps]
 * @returns {Promise<Response>}
 */
export async function handleResendWebhook(request, env, { now = Date.now(), ctx, fetchImpl } = {}) {
  if (request.method !== 'POST') return methodNotAllowed();
  if (!env?.RESEND_WEBHOOK_SECRET || !env?.PROFILES) return notConfigured('Resend webhook');

  const rawBody = await request.text();
  if (!verifyResendSignature(rawBody, request.headers, env.RESEND_WEBHOOK_SECRET, Math.floor(now / 1000))) {
    return json({ error: 'Invalid signature' }, 400);
  }
  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const meaning = Object.hasOwn(EVENTS, event?.type) ? EVENTS[event.type] : null;
  const { uid, campaign } = event?.data?.tags ?? {};
  if (!meaning || !isLinkableUid(uid) || !CAMPAIGN_PATTERN.test(String(campaign ?? ''))) return json({ received: true });

  const lasting = isLasting(event);
  try {
    // Someone who removed the app since has no record here, and gets none.
    const contact = await env.PROFILES.get(contactKey(uid), 'json');
    if (!contact) return json({ received: true });
    // A complaint is about us; a bounce is about one address, perhaps an old one.
    if (lasting && (meaning.reason === 'complained' || isCurrentAddress(contact, event.data.to))) {
      const { recorded } = await recordOptOut(env.PROFILES, uid, now, meaning.reason);
      if (recorded) console.log(`Email opt-out recorded for ${uid}: ${meaning.reason}`);
    }
  } catch (error) {
    console.error(`Resend webhook: could not record ${event.type} for ${uid}:`, error?.message || error);
    return json({ error: 'Try again' }, 500);
  }

  const capture = deterministicEventUuid(`resend:${request.headers.get('svix-id')}`).then((uuid) =>
    capturePostHogEvent(
      env,
      meaning.name,
      { distinct_id: `zoom:${uid}`, campaign, lasting, $host: new URL(request.url).host },
      { uuid, ...(fetchImpl ? { fetchImpl } : {}) }
    )
  );
  if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(capture);
  else await capture;
  return json({ received: true });
}
