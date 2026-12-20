/**
 * Resend's batch endpoint, as the sender scripts/lib/announce.mjs expects:
 * `sendBatch(messages, { idempotencyKey })` answers
 *
 *   { ok: true, ids }                                  every message accepted
 *   { ok: false, retry: true, ... }                    try the same call again
 *   { ok: false, stop: 'quota' | 'fatal', ... }        stop the run
 *
 * Why Resend and not the Worker's Cloudflare binding is in
 * docs/EMAIL_ANNOUNCEMENTS.md. The API: up to 100 messages a call, all or
 * nothing (strict validation), 10 requests a second per team, and an
 * Idempotency-Key kept for 24 hours
 * (https://resend.com/docs/api-reference/emails/send-batch-emails).
 * `cancelEmail(id)` cancels one scheduled email
 * (https://resend.com/docs/api-reference/emails/cancel-email).
 */

export const RESEND_BATCH_URL = 'https://api.resend.com/emails/batch';
export const RESEND_EMAILS_URL = 'https://api.resend.com/emails';

// Resend's own names for "you are out of sends": not worth retrying today.
const QUOTA_ERRORS = new Set(['daily_quota_exceeded', 'monthly_quota_exceeded']);
// Worth the same call again after a pause. A 409 with this name means the
// first try with this key is still being processed.
const RETRY_ERRORS = new Set(['rate_limit_exceeded', 'concurrent_idempotent_requests']);

/** Our message shape to Resend's: snake_case reply_to, `to` as a list. */
export function toResendEmail(message) {
  return {
    from: message.from,
    to: [message.to],
    ...(message.replyTo ? { reply_to: message.replyTo } : {}),
    subject: message.subject,
    html: message.html,
    text: message.text,
    headers: message.headers,
    ...(message.tags ? { tags: message.tags } : {}),
    // Resend holds it and delivers it then, up to 30 days ahead.
    ...(message.scheduledAt ? { scheduled_at: message.scheduledAt } : {}),
  };
}

function retryAfterMs(response) {
  const seconds = Number(response.headers?.get?.('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

/** A refused call as the sender reports it: retry, stop for the day, or stop. */
async function failureOf(response) {
  const payload = await response.json().catch(() => null);
  const name = typeof payload?.name === 'string' ? payload.name : `http_${response.status}`;
  const failure = {
    ok: false,
    status: response.status,
    name,
    message: typeof payload?.message === 'string' ? payload.message : response.statusText || 'request failed',
    retryAfterMs: retryAfterMs(response),
  };
  if (QUOTA_ERRORS.has(name)) return { ...failure, stop: 'quota' };
  if (RETRY_ERRORS.has(name) || response.status === 429 || response.status >= 500) return { ...failure, retry: true };
  return { ...failure, stop: 'fatal' };
}

const networkError = (error) => ({ ok: false, retry: true, status: 0, name: 'network_error', message: error?.message || String(error) });

/**
 * @param {{apiKey: string, fetchImpl?: typeof fetch, url?: string, emailsUrl?: string}} options
 */
export function resendSender({ apiKey, fetchImpl = fetch, url = RESEND_BATCH_URL, emailsUrl = RESEND_EMAILS_URL }) {
  return {
    name: 'Resend',
    async sendBatch(messages, { idempotencyKey }) {
      let response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify(messages.map(toResendEmail)),
        });
      } catch (error) {
        // Unknown whether Resend got it; the idempotency key makes a retry safe.
        return networkError(error);
      }
      if (!response.ok) return failureOf(response);
      const payload = await response.json().catch(() => null);
      const data = Array.isArray(payload?.data) ? payload.data : [];
      return { ok: true, ids: messages.map((_, i) => data[i]?.id ?? null) };
    },

    async cancelEmail(id) {
      let response;
      try {
        response = await fetchImpl(`${emailsUrl}/${encodeURIComponent(id)}/cancel`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}` },
        });
      } catch (error) {
        return networkError(error);
      }
      return response.ok ? { ok: true } : failureOf(response);
    },
  };
}
