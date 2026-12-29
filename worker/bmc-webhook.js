import crypto from 'node:crypto';
import { json, methodNotAllowed, notConfigured } from './http.js';
import { analyticsHost } from './plan-property.js';
import { capturePostHogEvent, deterministicEventUuid } from './posthog.js';

/**
 * POST /api/webhooks/buymeacoffee — Buy Me a Coffee telling us a donation
 * happened (#249): the other end of the `cta_clicked` / `patron` clicks.
 *
 * The event also carries the supporter's name, email and note. None of that is
 * stored, logged or sent on: the Buy Me a Coffee dashboard is where to read it.
 *
 * The signature is HMAC-SHA256 over the raw body, with no time in it, so a
 * captured delivery can be sent again at any time. That is harmless, like a
 * redelivery: each payment has one record, and each event on it counts once.
 * What names an event is its type and the payment id. `event_id` does not: the
 * spec calls it the id of "this delivery attempt".
 *
 * PostHog goes first and the record second, in one write that says whether
 * PostHog took it (KV refuses a second write to a key within a second). If the
 * write fails we answer 500, and the retry sends PostHog the same uuid and time.
 *
 * Fields: https://cdn.buymeacoffee.com/assets/integrations/bmc-webhooks-openapi.json
 */

export const BMC_WEBHOOK_PATH = '/api/webhooks/buymeacoffee';

// Buy Me a Coffee waits 15 seconds for an answer; a slow PostHog must not use them up.
const POSTHOG_TIMEOUT_MS = 5000;

/**
 * The events that count: their name in PostHog, and the field of `data` that
 * says when it happened (Unix seconds). The other types are answered and left
 * alone: a renewal has no event of its own, and the shop, commissions and
 * wishlist are not used.
 */
const EVENTS = {
  'donation.created': { name: 'patron_donation_completed', at: 'created_at' },
  'donation.refunded': { name: 'patron_donation_refunded', at: 'refunded_at' },
  'recurring_donation.started': { name: 'patron_recurring_started', at: 'started_at' },
  'recurring_donation.cancelled': { name: 'patron_recurring_cancelled', at: 'canceled_at' },
  'membership.started': { name: 'patron_membership_started', at: 'started_at' },
  'membership.cancelled': { name: 'patron_membership_cancelled', at: 'canceled_at' },
};

/** `bmc:donation:98765`, `bmc:recurring_donation:12`, `bmc:membership:7`. */
export const bmcRecordKey = (type, id) => `bmc:${type.split('.')[0]}:${id}`;

/** The hex signature Buy Me a Coffee sends as `x-signature-sha256`. */
export const signBmcPayload = (rawBody, secret) => crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

/** Whether Buy Me a Coffee sent exactly this body. Never throws. */
export function verifyBmcSignature(rawBody, signature, secret) {
  if (!/^[0-9a-f]{64}$/i.test(signature ?? '')) return false;
  return crypto.timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(signBmcPayload(rawBody, secret), 'hex'));
}

const numberOrNull = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const codeOrNull = (value, pattern) => (typeof value === 'string' && pattern.test(value) ? value : null);

/** When it happened, as ISO text. The same on every retry, so PostHog sees one event. */
function happenedAt(event, field) {
  const seconds = [event.data[field], event.created].find((value) => Number.isInteger(value) && value > 0);
  return seconds ? new Date(seconds * 1000).toISOString() : null;
}

/** Send one event to PostHog. Never throws; says whether PostHog took it. */
async function countInPostHog(env, name, properties, { uuid, timestamp, fetchImpl }) {
  let taken = false;
  await capturePostHogEvent(env, name, properties, {
    uuid,
    timestamp,
    fetchImpl: async (url, init) => {
      const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(POSTHOG_TIMEOUT_MS) });
      taken = response.ok;
      if (!taken) console.error(`PostHog refused ${name}: ${response.status}`);
      return response;
    },
  });
  return taken;
}

/**
 * @param {Request} request
 * @param {Object} env - PROFILES, BMC_WEBHOOK_SECRET, POSTHOG_API_KEY, WEB_ORIGIN
 * @param {{now?: number, fetchImpl?: typeof fetch}} [deps] - `fetchImpl` is PostHog's, for tests
 * @returns {Promise<Response>}
 */
export async function handleBmcWebhook(request, env, { now = Date.now(), fetchImpl = fetch } = {}) {
  if (request.method !== 'POST') return methodNotAllowed();
  if (!env?.BMC_WEBHOOK_SECRET || !env?.PROFILES) return notConfigured('Buy Me a Coffee webhook');

  const rawBody = await request.text();
  if (!verifyBmcSignature(rawBody, request.headers.get('x-signature-sha256'), env.BMC_WEBHOOK_SECRET)) {
    return json({ error: 'Invalid signature' }, 401);
  }
  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }

  // "Send test event" in their dashboard. Its payment is made up.
  if (event?.live_mode === false) return json({ received: true, test: true });
  const meaning = Object.hasOwn(EVENTS, event?.type) ? EVENTS[event.type] : null;
  if (!meaning) return json({ received: true, ignored: true });
  const { type, data } = event;
  // A failed delivery shows in their dashboard; a 200 would lose the donation unseen.
  if (event.live_mode !== true || !Number.isInteger(data?.id)) return json({ error: 'Malformed event' }, 400);

  const key = bmcRecordKey(type, data.id);
  try {
    const previous = await env.PROFILES.get(key, 'json');
    if (previous?.events?.[type]?.counted) return json({ received: true, duplicate: true });

    const amount = numberOrNull(data.amount);
    const currency = codeOrNull(data.currency, /^[A-Za-z]{3}$/)?.toUpperCase() ?? null;
    const about = type.startsWith('donation.')
      ? { coffee_count: numberOrNull(data.coffee_count) }
      : { interval: codeOrNull(data.duration_type, /^(month|year)$/) };
    const at = happenedAt(event, meaning.at) ?? new Date(now).toISOString();

    const counted = await countInPostHog(
      env,
      meaning.name,
      {
        // The payment, not the person: supporters get no profile.
        distinct_id: key,
        $process_person_profile: false,
        provider: 'buymeacoffee',
        amount,
        currency,
        ...about,
        live_mode: true,
        source: 'webhook',
        $host: analyticsHost(env),
      },
      { uuid: await deterministicEventUuid(`${key}:${type}`), timestamp: at, fetchImpl }
    );

    const events = {
      ...previous?.events,
      [type]: { eventId: numberOrNull(event.event_id), at, receivedAt: new Date(now).toISOString(), amount, counted },
    };
    const record = { ...previous, id: data.id, currency, ...about, events };
    // The metadata is what `wrangler kv key list --prefix bmc:` shows, for the monthly check.
    const metadata = {
      amount,
      currency,
      events: Object.keys(events),
      counted: Object.values(events).every((entry) => entry.counted),
    };
    await env.PROFILES.put(key, JSON.stringify(record), { metadata });
  } catch (error) {
    console.error(`Buy Me a Coffee webhook: could not record ${type} for ${key}:`, error?.message || error);
    return json({ error: 'Try again' }, 500);
  }
  return json({ received: true });
}
