/**
 * The steps the send command (scripts/announce.mjs) and the control page
 * (scripts/announce-ui.mjs) share: who a campaign reaches, the sample message,
 * every real message, and the check that the deployed Worker accepts the
 * local signing key. The store and fetch come in as arguments, as in
 * scripts/lib/announce.mjs.
 */

import { UNSUBSCRIBE_PATH, unsubscribeUrl } from '../../worker/unsubscribe.js';
import { DEFAULT_MIN_DAYS_SINCE_LAST, MAX_BATCH, loadAudience, renderMessage, scheduledSends, selectRecipients } from './announce.mjs';
import { CANCELLED_EVENT, SENT_EVENT } from './posthog-events.mjs';
import { readSegment } from './segments.mjs';

/** A made-up recipient, so a preview or a dry run never shows a real person. */
export const SAMPLE_RECIPIENT = Object.freeze({ uid: 'sample-recipient', email: 'someone@example.com', firstName: 'Alex' });

/** An address on screen as a***@example.com: enough to recognise your own. */
export const maskEmail = (email) => String(email).replace(/^(.)[^@]*@/, '$1***@');

/**
 * Who this campaign reaches now, from KV: the counts the dry run prints, a
 * row per contact, the recipients of this run (after --only and --limit), and
 * what is scheduled. Pass `audience` to reuse a recent read. Throws when the
 * campaign names a segment whose list can't be read.
 */
export async function survey(store, campaign, { only, limit = Infinity, now = Date.now(), audience: loaded } = {}) {
  const audience = loaded ?? (await loadAudience(store));
  const { recipients, counts, rows } = selectRecipients(audience, campaign.id, {
    only,
    segment: campaign.segment ? readSegment(campaign.segment) : null,
    minDaysSinceLast: campaign.minDaysSinceLast ?? DEFAULT_MIN_DAYS_SINCE_LAST,
    now,
  });
  const thisRun = recipients.slice(0, limit);
  return {
    audience,
    counts,
    rows,
    thisRun,
    batches: Math.ceil(thisRun.length / MAX_BATCH),
    scheduled: scheduledSends(audience.mailLogs, campaign.id, now),
  };
}

/** The campaign rendered for SAMPLE_RECIPIENT; an unsigned link without a key. */
export function sampleMessage(campaign, { origin, signingKey, postalAddress }) {
  const link = signingKey
    ? unsubscribeUrl(origin, signingKey, SAMPLE_RECIPIENT.uid, campaign.id)
    : `${origin}${UNSUBSCRIBE_PATH}?u=${SAMPLE_RECIPIENT.uid}&s=UNSIGNED-set-UNSUBSCRIBE_SIGNING_KEY`;
  return renderMessage(campaign, SAMPLE_RECIPIENT, { unsubscribeUrl: link, postalAddress, origin });
}

/**
 * Every message of a run, rendered before the first goes out: a contact the
 * link cannot be signed for stops the run here, not halfway through it.
 */
export function renderAll(campaign, recipients, { origin, signingKey, postalAddress }) {
  return new Map(
    recipients.map((recipient) => [
      recipient.uid,
      renderMessage(campaign, recipient, {
        unsubscribeUrl: unsubscribeUrl(origin, signingKey, recipient.uid, campaign.id),
        postalAddress,
        origin,
      }),
    ])
  );
}

/**
 * The deployed Worker must accept links signed with the local key, or every
 * unsubscribe link in the send would answer "doesn't work". A GET to the
 * page records nothing; 200 means the signature checked out.
 */
export async function checkUnsubscribeLink(origin, signingKey, fetchImpl = fetch) {
  const url = unsubscribeUrl(origin, signingKey, 'announce-preflight');
  try {
    const response = await fetchImpl(url, { method: 'GET', redirect: 'manual' });
    if (response.status === 200) return { ok: true };
    const why = {
      400: 'the deployed Worker rejects this key: UNSUBSCRIBE_SIGNING_KEY differs from its secret',
      404: `${UNSUBSCRIBE_PATH} is not deployed on this environment yet`,
      503: 'the deployed Worker has no UNSUBSCRIBE_SIGNING_KEY secret',
    }[response.status];
    return { ok: false, message: why ?? `unexpected answer ${response.status}` };
  } catch (error) {
    return { ok: false, message: `could not reach ${origin}: ${error?.message || error}` };
  }
}

/** What to do after a run that stopped, by the reason sendAnnouncement gives. */
export function stoppedAdvice(summary) {
  return (
    {
      quota: 'The provider quota is used up. Run it again after the reset (midnight UTC on Resend Free); the log skips everyone already sent to.',
      log: `Those messages went out but are not logged. Run it again now, with the same campaign and segment, to log them without sending twice (Resend remembers the batch for 24 hours). Uids: ${summary.logFailures
        .flatMap((f) => f.uids)
        .join(' ')}`,
      fatal: 'Fix the cause and run it again; the log skips everyone already sent to.',
      late: 'The scheduled time came too close while this ran. Run it again with a later time; the log skips everyone already scheduled.',
    }[summary.stopped?.reason] ?? ''
  );
}

/**
 * The onBatch hook that records each accepted batch in PostHog, and what to
 * say when it can't. A test send (--only) is marked so a dashboard can leave
 * it out.
 */
export function recordSends(recorder, { campaign, scheduledAt, test, print }) {
  return async ({ recipients }) => {
    const result = await recorder.record(SENT_EVENT, recipients.map((r) => r.uid), {
      campaign: campaign.id,
      scheduled: Boolean(scheduledAt),
      ...(scheduledAt ? { scheduled_for: scheduledAt } : {}),
      test: Boolean(test),
      provider: 'resend',
    });
    if (!result.ok && !result.skipped) print(`Not recorded in PostHog: ${result.message}`);
  };
}

/** Record the cancelled ones; say so when it fails. */
export async function recordCancels(recorder, { campaign, uids, print }) {
  const result = await recorder.record(CANCELLED_EVENT, uids, { campaign: campaign.id });
  if (!result.ok && !result.skipped) print(`Cancels not recorded in PostHog: ${result.message}`);
}
