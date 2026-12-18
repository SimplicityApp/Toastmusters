/**
 * Server-side PostHog capture, shared by every Worker module that records an
 * event (the Zoom webhook, web sign-in).
 *
 * Release flags (flags.js) and stats (stats.js) talk to other PostHog endpoints
 * and keep their own fetch code; this is only the /capture/ door.
 */

export const POSTHOG_CAPTURE_URL = 'https://us.i.posthog.com/capture/';

/**
 * Send one event to PostHog's HTTP capture API.
 *
 * Never throws: analytics must not be able to break the request that records
 * it. With no POSTHOG_API_KEY it does nothing, so local runs and tests that do
 * not set the key never reach the network.
 *
 * Callers that should not hold their response for PostHog hand the returned
 * promise to `ctx.waitUntil` instead of awaiting it.
 *
 * `uuid` makes a retry harmless: PostHog keeps one event per uuid, so a caller
 * that may send the same thing twice (a webhook Stripe redelivers) derives it
 * from what it is recording (`deterministicEventUuid`). `timestamp` places the
 * event when it happened rather than when it was sent.
 *
 * @param {Object} env - POSTHOG_API_KEY
 * @param {string} eventName - snake_case event name
 * @param {Object} [properties] - event properties; `distinct_id` names the person
 * @param {{fetchImpl?: typeof fetch, uuid?: string, timestamp?: string}} [options] - injectable fetch, for tests
 * @returns {Promise<void>}
 */
export async function capturePostHogEvent(env, eventName, properties = {}, { fetchImpl = fetch, uuid, timestamp } = {}) {
  const apiKey = env?.POSTHOG_API_KEY;
  if (!apiKey) return;

  try {
    await fetchImpl(POSTHOG_CAPTURE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        event: eventName,
        properties: {
          // The webhook's historical fallback; every caller passes its own today.
          distinct_id: properties.distinct_id || 'zoom-webhook',
          // PostHog places an event by the address that sent it, here the
          // Worker's (Cloudflare's), and copies that place onto the person:
          // every server event moved its person to a US data centre. The
          // visitor's own events keep placing them. A caller may still opt in.
          $geoip_disable: true,
          ...properties,
        },
        timestamp: timestamp || new Date().toISOString(),
        ...(uuid ? { uuid } : {}),
      }),
    });
  } catch (err) {
    console.error('PostHog capture failed:', err?.message || err);
  }
}

/**
 * A UUID that is the same every time for the same `key`, so sending an event
 * twice records it once. SHA-256 of the key, shaped as a version-5-style UUID
 * (PostHog checks the shape, not the version).
 *
 * @param {string} key - e.g. `stripe:evt_123:subscription_started`
 * @returns {Promise<string>}
 */
export async function deterministicEventUuid(key) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(key))));
  const bytes = digest.slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
