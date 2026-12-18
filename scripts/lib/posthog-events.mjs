/**
 * The announcement email's events in PostHog, from the send command and the
 * control page: one `announcement_email_sent` per message Resend accepted, and
 * one `announcement_email_cancelled` per scheduled message called back. The
 * Worker records `email_unsubscribed` itself (worker/unsubscribe.js).
 *
 * Each event is under the person's PostHog id, `zoom:<uid>`, the one the app
 * identifies them by. No address, name or message goes with it: the privacy
 * policy says the analytics count these emails without the email address.
 *
 * Needs the public project key (phc_…), as POSTHOG_API_KEY or
 * VITE_PUBLIC_POSTHOG_KEY; without one, nothing is recorded and sending works
 * as before. Recording never stops a send: a failure is reported, not thrown.
 */

export const POSTHOG_BATCH_URL = 'https://us.i.posthog.com/batch/';
export const SENT_EVENT = 'announcement_email_sent';
export const CANCELLED_EVENT = 'announcement_email_cancelled';

/** The public project key from the environment, or ''. */
export function posthogKeyFromEnv(env = process.env) {
  return (env.POSTHOG_API_KEY || env.VITE_PUBLIC_POSTHOG_KEY || '').trim();
}

/**
 * @param {Object} options
 * @param {string} options.apiKey - the public project key, phc_…
 * @param {string} options.host - the deployment's host, so the project's
 *   test-account filter treats dev like the rest of dev
 * @param {'production'|'dev'} options.environment
 * @param {typeof fetch} [options.fetchImpl]
 */
export function posthogRecorder({ apiKey, host, environment, fetchImpl = fetch, url = POSTHOG_BATCH_URL }) {
  return {
    enabled: Boolean(apiKey),

    /**
     * One event per uid, in one request.
     * @returns {Promise<{ok: boolean, count: number, skipped?: boolean, message?: string}>}
     */
    async record(event, uids, properties = {}, timestamp = new Date().toISOString()) {
      if (!apiKey) return { ok: false, skipped: true, count: 0, message: 'no PostHog key' };
      if (!uids.length) return { ok: true, count: 0 };
      try {
        const response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_key: apiKey,
            batch: uids.map((uid) => ({
              event,
              properties: { distinct_id: `zoom:${uid}`, environment, $host: host, ...properties },
              timestamp,
            })),
          }),
        });
        return response.ok
          ? { ok: true, count: uids.length }
          : { ok: false, count: 0, message: `PostHog answered ${response.status}` };
      } catch (error) {
        return { ok: false, count: 0, message: error?.message || String(error) };
      }
    },
  };
}
