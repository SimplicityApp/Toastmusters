/**
 * One announcement email to every stored Zoom contact who said yes to email
 * updates in the app and has not opted out.
 *
 * The logic of `scripts/announce.mjs`, kept free of I/O so it can be tested:
 * the KV store and the mail provider come in as arguments. The keys and the
 * signed unsubscribe link are the Worker's (worker/unsubscribe.js), the email
 * rules are the contact record's (worker/email.js). How to run it, and why the
 * mail goes through Resend rather than Cloudflare, is in
 * docs/EMAIL_ANNOUNCEMENTS.md.
 */

import crypto from 'node:crypto';
import { contactKey } from '../../worker/contact.js';
import { isEmailish, normalizeEmail } from '../../worker/email.js';
import { OPT_IN_PREFIX } from '../../worker/email-updates.js';
import { MAIL_LOG_PREFIX, OPT_OUT_PREFIX, isLinkableUid, mailLogKey } from '../../worker/unsubscribe.js';
import { SEGMENT_NAME } from './segments.mjs';

export const CONTACT_PREFIX = contactKey('');

/** Resend's batch endpoint takes at most 100 messages per call. */
export const MAX_BATCH = 100;

/** How far ahead Resend schedules an email. */
export const MAX_SCHEDULE_DAYS = 30;

/**
 * Days a person is left alone after any other campaign, unless the campaign
 * file says otherwise in "minDaysSinceLast".
 */
export const DEFAULT_MIN_DAYS_SINCE_LAST = 14;

// Room for the run itself: a batch handed over after its time goes out at once.
const MIN_SCHEDULE_LEAD_MS = 10 * 60 * 1000;
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

// A campaign id goes into KV keys' values, the provider's tags and the
// idempotency key; the provider allows only these characters in a tag.
const CAMPAIGN_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

// ---------------------------------------------------------------------------
// The campaign file
// ---------------------------------------------------------------------------

/** The address inside `Name <address>`, or the string itself. */
export function addressOf(value) {
  if (typeof value !== 'string') return '';
  const match = value.match(/<([^<>]+)>\s*$/);
  return (match ? match[1] : value).trim();
}

// A campaign's own opening words, such as "Happy holidays": the name and the
// "!" are added, so they end in a letter or a digit.
const GREETING = /^(?!\s)[^\p{Cc}]{0,59}[\p{L}\p{N}]$/u;

const CAMPAIGN_FIELDS = [
  'id', 'draft', 'draftNotes', 'from', 'replyTo', 'subject', 'preheader', 'greeting', 'paragraphs', 'minDaysSinceLast', 'segment', 'cta', 'signoff', 'sender',
];

/**
 * What is wrong with a campaign file, as sentences. Empty when it can be
 * rendered. Problems that only stop a live send are in sendProblems.
 */
export function campaignProblems(campaign) {
  const problems = [];
  if (!campaign || typeof campaign !== 'object') return ['The campaign file is not a JSON object.'];
  const nonEmpty = (value) => typeof value === 'string' && value.trim().length > 0;

  // A misspelled "segment" would otherwise mean everyone.
  const unknown = Object.keys(campaign).filter((name) => !CAMPAIGN_FIELDS.includes(name));
  if (unknown.length) problems.push(`Not a campaign field: ${unknown.map((name) => `"${name}"`).join(', ')}.`);
  if (!CAMPAIGN_ID_PATTERN.test(String(campaign.id ?? ''))) {
    problems.push('"id" must be 1 to 64 letters, digits, "-" or "_" (it names the send in the log).');
  }
  if (!isEmailish(addressOf(campaign.from))) problems.push('"from" must be an address, or "Name <address>".');
  if (campaign.replyTo !== undefined && !isEmailish(campaign.replyTo)) problems.push('"replyTo" must be an address.');
  if (!nonEmpty(campaign.subject) || campaign.subject.length > 200) problems.push('"subject" must be 1 to 200 characters.');
  if (campaign.greeting !== undefined && !(typeof campaign.greeting === 'string' && GREETING.test(campaign.greeting))) {
    problems.push('"greeting" must be up to 60 characters with no end mark, such as "Happy holidays": the name and "!" are added.');
  }
  if (!Array.isArray(campaign.paragraphs) || !campaign.paragraphs.length || !campaign.paragraphs.every(nonEmpty)) {
    problems.push('"paragraphs" must be a list of non-empty strings.');
  }
  if (campaign.cta !== undefined) {
    if (!nonEmpty(campaign.cta?.label) || !/^https:\/\//.test(String(campaign.cta?.url ?? ''))) {
      problems.push('"cta" needs a "label" and an https "url".');
    }
  }
  const days = campaign.minDaysSinceLast;
  if (days !== undefined && !(Number.isInteger(days) && days >= 0 && days <= 365)) problems.push('"minDaysSinceLast" must be a whole number of days, 0 to 365.');
  if (campaign.segment !== undefined && !(typeof campaign.segment === 'string' && SEGMENT_NAME.test(campaign.segment))) {
    problems.push('"segment" must be the name of a list: small letters, digits and "-".');
  }
  if (!nonEmpty(campaign.sender?.name)) problems.push('"sender.name" must name who sends the email (CASL).');
  if (!isEmailish(campaign.sender?.contactEmail)) problems.push('"sender.contactEmail" must be an address people can write to (CASL).');
  return problems;
}

/** What stops a live send, on top of campaignProblems. */
export function sendProblems(campaign, { postalAddress, signingKey, apiKey }) {
  const problems = [];
  if (campaign?.draft) problems.push('The campaign is marked "draft": true. Remove it once the copy is final.');
  if (!postalAddress?.trim()) problems.push('ANNOUNCE_POSTAL_ADDRESS is not set: CASL requires a mailing address in every message.');
  if (!signingKey) problems.push('UNSUBSCRIBE_SIGNING_KEY is not set: every message needs its signed unsubscribe link.');
  if (!apiKey) problems.push('RESEND_API_KEY is not set.');
  return problems;
}

/**
 * A --at value as the UTC time Resend's `scheduled_at` takes, or the problem
 * with it. Only an ISO 8601 time with its zone: "tomorrow at 9" or a time with
 * no zone would mean whatever this machine's clock or Resend's parser thinks.
 *
 * @returns {{iso: string} | {problem: string}}
 */
export function parseScheduleTime(value, now = Date.now()) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!ISO_WITH_ZONE.test(text)) {
    return { problem: '--at needs a date and time with its zone, such as 2027-01-05T14:00Z or 2027-01-05T09:00-05:00.' };
  }
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return { problem: `--at ${text} is not a real date and time.` };
  if (ms < now + MIN_SCHEDULE_LEAD_MS) return { problem: '--at must be at least 10 minutes from now.' };
  if (ms > now + MAX_SCHEDULE_DAYS * 86_400_000) return { problem: `--at can be at most ${MAX_SCHEDULE_DAYS} days ahead (Resend's limit).` };
  return { iso: new Date(ms).toISOString() };
}

// ---------------------------------------------------------------------------
// Who gets it
// ---------------------------------------------------------------------------

const parseJson = (raw) => {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

const uidAfter = (prefix) => (key) => key.slice(prefix.length);

/**
 * Everything a send needs from KV: the contacts, who said yes, the opt-outs
 * and the log.
 *
 * @param {{listKeys: (prefix: string) => Promise<string[]>, getMany: (keys: string[]) => Promise<Map<string, string|null>>}} store
 */
export async function loadAudience(store) {
  const [contactKeys, optInKeys, optOutKeys, logKeys] = await Promise.all([
    store.listKeys(CONTACT_PREFIX),
    store.listKeys(OPT_IN_PREFIX),
    store.listKeys(OPT_OUT_PREFIX),
    store.listKeys(MAIL_LOG_PREFIX),
  ]);
  const [contactValues, logValues] = await Promise.all([store.getMany(contactKeys), store.getMany(logKeys)]);

  const contacts = contactKeys.map((key) => ({ uid: uidAfter(CONTACT_PREFIX)(key), record: parseJson(contactValues.get(key)) }));
  const optIns = new Set(optInKeys.map(uidAfter(OPT_IN_PREFIX)));
  const optOuts = new Set(optOutKeys.map(uidAfter(OPT_OUT_PREFIX)));
  const mailLogs = new Map(logKeys.map((key) => [uidAfter(MAIL_LOG_PREFIX)(key), parseJson(logValues.get(key)) ?? {}]));
  return { contacts, optIns, optOuts, mailLogs };
}

/** The opt-outs alone, read again before every batch. */
export async function loadOptOuts(store) {
  return new Set((await store.listKeys(OPT_OUT_PREFIX)).map(uidAfter(OPT_OUT_PREFIX)));
}

// A name from Zoom goes into the greeting only: no control characters, and
// nothing long enough to be anything but a name.
function cleanFirstName(value) {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  return cleaned && cleaned.length <= 50 ? cleaned : null;
}

/** When any other campaign last wrote, or will write, to one of these uids; 0 for never. */
function lastWrittenAt(uids, mailLogs, campaignId) {
  const times = uids.flatMap((uid) =>
    Object.entries(mailLogs.get(uid) ?? {})
      .filter(([id]) => id !== campaignId)
      .map(([, entry]) => Date.parse(entry?.scheduledFor) || Number(entry?.at) || 0)
  );
  return Math.max(0, ...times);
}

/**
 * Pick the recipients of one campaign.
 *
 * One message per address: when two uids share an address (two Zoom accounts,
 * one inbox), an opt-out or an earlier send on either counts for the address,
 * and otherwise the most recently updated record is the one written to. A yes
 * under either counts for the address too: the same inbox gave it.
 *
 * Nobody is written to without a yes (worker/email-updates.js), and no campaign
 * field turns that off: Resend closes accounts that mail people who never opted
 * in, and the club admin links go out through the same account.
 *
 * @param {{contacts: Array<{uid: string, record: any}>, optIns: Set<string>, optOuts: Set<string>, mailLogs: Map<string, Object>}} audience
 * @param {string} campaignId
 * @param {Object} [options]
 * @param {string} [options.only] - one uid or address, for a test send. The
 *   owner names that person, so neither the yes, the segment nor the pause applies.
 * @param {Set<string>|null} [options.segment] - only these uids (readSegment)
 * @param {number} [options.minDaysSinceLast] - leave out anyone another
 *   campaign wrote to in the last so many days, or is scheduled to; 0 for off
 * @param {number} [options.now]
 * @returns {{recipients: Array<{uid: string, uids: string[], email: string, firstName: string|null}>, counts: Object}}
 */
export function selectRecipients({ contacts, optIns, optOuts, mailLogs }, campaignId, { only, segment = null, minDaysSinceLast = 0, now = Date.now() } = {}) {
  const counts = {
    contacts: contacts.length, noEmail: 0, badId: 0, optedOut: 0, alreadySent: 0, noOptIn: 0, notInSegment: 0, tooSoon: 0, duplicate: 0, notSelected: 0, recipients: 0,
  };

  // One row per contact, saying what this campaign does with it: the control
  // page's list. Built beside the counts so the two always agree.
  const rows = [];
  const row = (c, status, extra = {}) =>
    rows.push({
      uid: c.uid,
      email: c.email,
      name: [c.firstName, c.lastName].filter(Boolean).join(' '),
      updatedAt: c.updatedAt,
      status,
      ...extra,
    });

  const byEmail = new Map();
  for (const { uid, record } of contacts) {
    const email = isEmailish(record?.email) ? normalizeEmail(record.email) : null;
    const contact = {
      uid,
      email: email ?? (typeof record?.email === 'string' ? record.email : ''),
      firstName: cleanFirstName(record?.firstName),
      lastName: cleanFirstName(record?.lastName),
      updatedAt: Number(record?.updatedAt) || 0,
    };
    if (!email) {
      counts.noEmail += 1;
      row(contact, 'no-email');
      continue;
    }
    // No unsubscribe link can be signed for it, so it gets no message: the
    // dry run counts it rather than the live send stopping on it.
    if (!isLinkableUid(uid)) {
      counts.badId += 1;
      row(contact, 'bad-id');
      continue;
    }
    const group = byEmail.get(email) ?? [];
    group.push(contact);
    byEmail.set(email, group);
  }

  const onlyEmail = only && only.includes('@') ? normalizeEmail(only) : null;
  const recipients = [];
  for (const [email, group] of byEmail) {
    if (group.some((c) => optOuts.has(c.uid))) {
      counts.optedOut += group.length;
      for (const c of group) row(c, 'opted-out');
      continue;
    }
    if (group.some((c) => mailLogs.get(c.uid)?.[campaignId])) {
      counts.alreadySent += group.length;
      for (const c of group) {
        const entry = mailLogs.get(c.uid)?.[campaignId];
        row(c, 'already-sent', entry ? { sentAt: entry.at ?? null, scheduledFor: entry.scheduledFor ?? null } : {});
      }
      continue;
    }
    if (!only && !group.some((c) => optIns.has(c.uid))) {
      counts.noOptIn += group.length;
      for (const c of group) row(c, 'no-opt-in');
      continue;
    }
    if (!only && segment && !group.some((c) => segment.has(c.uid))) {
      counts.notInSegment += group.length;
      for (const c of group) row(c, 'not-in-segment');
      continue;
    }
    const lastAt = lastWrittenAt(group.map((c) => c.uid), mailLogs, campaignId);
    if (!only && minDaysSinceLast > 0 && lastAt > now - minDaysSinceLast * 86_400_000) {
      counts.tooSoon += group.length;
      for (const c of group) row(c, 'too-soon', { lastAt });
      continue;
    }
    group.sort((a, b) => b.updatedAt - a.updatedAt || a.uid.localeCompare(b.uid));
    counts.duplicate += group.length - 1;
    const [chosen] = group;
    for (const c of group.slice(1)) row(c, 'duplicate', { sameAs: chosen.uid });
    if (only && !(onlyEmail ? email === onlyEmail : group.some((c) => c.uid === only))) {
      counts.notSelected += 1;
      row(chosen, 'not-selected');
      continue;
    }
    row(chosen, 'recipient');
    // Every uid at this address rides along, so an opt-out under any of them
    // during the run still stops the message.
    recipients.push({ uid: chosen.uid, uids: group.map((c) => c.uid).sort(), email, firstName: chosen.firstName });
  }

  // A fixed order, so a rerun cuts the same batches and the provider's
  // idempotency key recognises one it has already accepted.
  recipients.sort((a, b) => a.uid.localeCompare(b.uid));
  counts.recipients = recipients.length;
  rows.sort((a, b) => a.email.localeCompare(b.email) || a.uid.localeCompare(b.uid));
  return { recipients, counts, rows };
}

// ---------------------------------------------------------------------------
// The message
// ---------------------------------------------------------------------------

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

// https links in a paragraph become links in the HTML part. Run on escaped
// text, which has no < or > left to end a URL early.
const linkify = (escaped) =>
  escaped.replace(/https:\/\/[^\s<]*[^\s<.,;:!?)]/g, (href) => `<a href="${href}" style="color:#772432">${href}</a>`);

/**
 * One rendered message: both bodies, and the headers that let a mail client
 * offer its own unsubscribe button. No images and no tracking: nothing in it
 * reports an open or a click.
 *
 * @param {Object} campaign
 * @param {{uid: string, email: string, firstName: string|null}} recipient
 * @param {{unsubscribeUrl: string, postalAddress: string, origin: string}} context
 */
export function renderMessage(campaign, recipient, { unsubscribeUrl, postalAddress, origin }) {
  const { firstName } = recipient;
  const greeting = campaign.greeting
    ? `${campaign.greeting}${firstName ? `, ${firstName}` : ''}!`
    : `Hi${firstName ? ` ${firstName}` : ''},`;
  const privacyUrl = new URL('/privacy', origin).toString();
  const address = postalAddress?.trim() || '[mailing address: set ANNOUNCE_POSTAL_ADDRESS]';
  const signoff = Array.isArray(campaign.signoff) ? campaign.signoff : [];
  const why =
    'You are getting this because emails about new features are on in Toastmusters Timer. You can turn them off in the app (Feedback), or with the link below. ' +
    'It goes to the email address on your Zoom account.';

  const text = [
    greeting,
    '',
    ...campaign.paragraphs.flatMap((p) => [p, '']),
    ...(campaign.cta ? [`${campaign.cta.label}: ${campaign.cta.url}`, ''] : []),
    ...(signoff.length ? [...signoff, ''] : []),
    '--',
    `${why} Our privacy policy: ${privacyUrl}`,
    `Unsubscribe: ${unsubscribeUrl}`,
    `${campaign.sender.name}, ${address}. Questions: ${campaign.sender.contactEmail}`,
  ].join('\n');

  const small = 'color:#6b7280;font-size:13px;line-height:1.5;margin:0 0 8px';
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(campaign.subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6">
${campaign.preheader ? `<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(campaign.preheader)}</div>` : ''}
<div style="max-width:560px;margin:0 auto;padding:24px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#111827">
<div style="background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;padding:24px;font-size:16px;line-height:1.55">
<p style="margin:0 0 16px">${escapeHtml(greeting)}</p>
${campaign.paragraphs.map((p) => `<p style="margin:0 0 16px">${linkify(escapeHtml(p))}</p>`).join('\n')}
${
  campaign.cta
    ? `<p style="margin:24px 0"><a href="${escapeHtml(campaign.cta.url)}" style="display:inline-block;background:#772432;color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600">${escapeHtml(campaign.cta.label)}</a></p>`
    : ''
}
${signoff.length ? `<p style="margin:0">${signoff.map(escapeHtml).join('<br>')}</p>` : ''}
</div>
<div style="padding:16px 8px 0">
<p style="${small}">${escapeHtml(why)} <a href="${escapeHtml(privacyUrl)}" style="color:#6b7280">Privacy policy</a></p>
<p style="${small}"><a href="${escapeHtml(unsubscribeUrl)}" style="color:#6b7280">Unsubscribe</a> from these emails.</p>
<p style="${small}">${escapeHtml(campaign.sender.name)}, ${escapeHtml(address)}. Questions: <a href="mailto:${escapeHtml(campaign.sender.contactEmail)}" style="color:#6b7280">${escapeHtml(campaign.sender.contactEmail)}</a></p>
</div>
</div>
</body></html>`;

  return {
    from: campaign.from,
    to: recipient.email,
    ...(campaign.replyTo ? { replyTo: campaign.replyTo } : {}),
    subject: campaign.subject,
    text,
    html,
    headers: {
      'List-Unsubscribe': `<${unsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    // Resend hands these back with a bounce or a complaint (worker/resend-webhook.js).
    tags: [
      { name: 'campaign', value: campaign.id },
      { name: 'uid', value: recipient.uid },
    ],
  };
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

/**
 * The idempotency key of one batch: the campaign and exactly who is in it.
 * Resend keeps a key for 24 hours and answers a repeat without sending again,
 * so a rerun after a crash between "accepted" and "logged" sends nothing twice.
 */
export function batchKey(campaignId, uids) {
  const digest = crypto.createHash('sha256').update(uids.join(',')).digest('hex').slice(0, 32);
  return `${campaignId}/${digest}`;
}

const MAX_ATTEMPTS = 5;

/** One provider call, again after a pause while it asks for a retry. */
async function withRetry(call, sleep) {
  let last;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    last = await call();
    if (last.ok || !last.retry) return last;
    if (attempt < MAX_ATTEMPTS) await sleep(last.retryAfterMs ?? 1000 * 2 ** attempt);
  }
  return { ...last, stop: 'fatal', retry: false, message: `${last.message} (gave up after ${MAX_ATTEMPTS} tries)` };
}

/** Write log entries, three tries; the last error, or null once written. */
async function putWithRetry(store, entries, sleep) {
  let error = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await store.putMany(entries);
      return null;
    } catch (caught) {
      error = caught;
      if (attempt < 3) await sleep(1000 * attempt);
    }
  }
  return error;
}

/**
 * Send to the recipients in batches, logging each batch the provider accepts.
 *
 * Stops, and says why, at the first batch that fails for good: a daily or
 * monthly quota (rerun later: the log skips everyone already sent to), or any
 * other refusal. Before each batch the opt-outs are read again, so someone who
 * unsubscribed from an earlier campaign a minute ago is not written to.
 *
 * @param {Object} args
 * @param {Array} args.recipients - from selectRecipients
 * @param {Object} args.campaign
 * @param {(recipient: Object) => Object} args.render - one message per recipient
 * @param {{sendBatch: Function}} args.provider
 * @param {{putMany: Function, listKeys: Function}} args.store
 * @param {Map<string, Object>} args.mailLogs - what the log held when the run began
 * @param {number} [args.limit] - send to at most this many in this run
 * @param {string} [args.scheduledAt] - from parseScheduleTime: hand the messages
 *   over now for Resend to deliver at this time
 * @param {number} [args.batchSize]
 * @param {(batch: {recipients: Array, ids: Array, at: number}) => Promise<void>} [args.onBatch]
 *   - after each accepted batch, for analytics; its failure never stops a run
 * @param {() => number} [args.now]
 * @param {(ms: number) => Promise<void>} [args.sleep]
 * @param {(line: string) => void} [args.print]
 */
export async function sendAnnouncement({
  recipients,
  campaign,
  render,
  provider,
  store,
  mailLogs,
  limit = Infinity,
  scheduledAt,
  batchSize = MAX_BATCH,
  onBatch,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  print = () => {},
}) {
  const summary = { sent: 0, batches: 0, optedOutDuringRun: 0, logFailures: [], stopped: null };
  const queue = recipients.slice(0, Math.max(0, limit));
  const size = Math.min(Math.max(1, batchSize), MAX_BATCH);

  for (let start = 0; start < queue.length; start += size) {
    if (scheduledAt && Date.parse(scheduledAt) < now() + 60_000) {
      // A long run (retries, a slow store) caught up with the time: the rest
      // would go out at once instead of when the owner asked.
      summary.stopped = { reason: 'late', status: 0, name: 'schedule_time_reached', message: `${scheduledAt} is less than a minute away` };
      print(`Stopped before batch ${summary.batches + 1}: the scheduled time is less than a minute away.`);
      break;
    }
    const optOuts = await loadOptOuts(store);
    const batch = queue.slice(start, start + size).filter((r) => {
      if (!(r.uids ?? [r.uid]).some((uid) => optOuts.has(uid))) return true;
      summary.optedOutDuringRun += 1;
      return false;
    });
    if (!batch.length) continue;

    const key = batchKey(campaign.id, batch.map((r) => r.uid));
    const messages = batch.map((r) => (scheduledAt ? { ...render(r), scheduledAt } : render(r)));
    const result = await withRetry(() => provider.sendBatch(messages, { idempotencyKey: key }), sleep);
    if (!result.ok) {
      summary.stopped = { reason: result.stop, status: result.status, name: result.name, message: result.message };
      print(`Stopped before batch ${summary.batches + 1}: ${result.name} (${result.status}) ${result.message}`);
      break;
    }

    summary.batches += 1;
    summary.sent += batch.length;
    print(`Batch ${summary.batches}: ${batch.length} ${scheduledAt ? 'scheduled' : 'accepted'} (${summary.sent} of ${queue.length}).`);

    const at = now();
    if (onBatch) {
      try {
        await onBatch({ recipients: batch, ids: result.ids ?? [], at });
      } catch (error) {
        print(`Batch ${summary.batches} went out, but recording it failed: ${error?.message || error}`);
      }
    }
    const entries = batch.map((r, i) => {
      const entry = { at, to: r.email, id: result.ids?.[i] ?? null, ...(scheduledAt ? { scheduledFor: scheduledAt } : {}) };
      const log = { ...(mailLogs.get(r.uid) ?? {}), [campaign.id]: entry };
      mailLogs.set(r.uid, log);
      return { key: mailLogKey(r.uid), value: JSON.stringify(log) };
    });
    const logError = await putWithRetry(store, entries, sleep);
    if (logError) {
      // Sent but not logged, so stop: the next batch's log would fail too. A
      // rerun within 24 hours cuts this same batch and the idempotency key
      // stops it going out twice; after that it would go out again.
      const message = logError?.message || String(logError);
      summary.logFailures.push({ batch: summary.batches, uids: batch.map((r) => r.uid), message });
      summary.stopped = { reason: 'log', status: 0, name: 'log_write_failed', message };
      print(`Batch ${summary.batches} was sent but its log write failed: ${message}`);
      break;
    }
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Scheduled sends
// ---------------------------------------------------------------------------

/**
 * This campaign's scheduled emails, from the log: the ones still waiting for
 * their time (and that Resend gave an id for, so they can be cancelled), and
 * how many are past their time, so already gone out.
 *
 * @param {Map<string, Object>} mailLogs
 */
export function scheduledSends(mailLogs, campaignId, now = Date.now()) {
  const pending = [];
  let past = 0;
  for (const [uid, log] of mailLogs) {
    const entry = log?.[campaignId];
    if (!entry?.scheduledFor) continue;
    if (Date.parse(entry.scheduledFor) > now && entry.id) pending.push({ uid, id: entry.id, scheduledFor: entry.scheduledFor });
    else past += 1;
  }
  pending.sort((a, b) => (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
  return { pending, past };
}

/**
 * Cancel scheduled emails one by one (Resend has no batch cancel), then take
 * each cancelled one out of the log, so a later run can schedule it again. An
 * email Resend won't cancel stays logged and is reported; the rest go on.
 *
 * @param {Object} args
 * @param {string} args.campaignId
 * @param {Array<{uid: string, id: string}>} args.pending - from scheduledSends
 * @param {{cancelEmail: Function}} args.provider
 * @param {{putMany: Function}} args.store
 * @param {Map<string, Object>} args.mailLogs
 * @param {number} [args.pauseMs] - between calls, under Resend's 10 a second
 */
export async function cancelScheduled({
  campaignId,
  pending,
  provider,
  store,
  mailLogs,
  pauseMs = 150,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  print = () => {},
}) {
  const summary = { cancelled: 0, cancelledUids: [], failed: [], logFailure: null };
  const cleared = [];
  for (const [index, item] of pending.entries()) {
    if (index > 0) await sleep(pauseMs);
    const result = await withRetry(() => provider.cancelEmail(item.id), sleep);
    if (!result.ok) {
      summary.failed.push({ uid: item.uid, id: item.id, name: result.name, message: result.message });
      print(`Not cancelled: ${item.uid} (${item.id}): ${result.name} ${result.message}`);
      continue;
    }
    summary.cancelled += 1;
    summary.cancelledUids.push(item.uid);
    const { [campaignId]: _cancelled, ...rest } = mailLogs.get(item.uid) ?? {};
    mailLogs.set(item.uid, rest);
    cleared.push({ uid: item.uid, entry: { key: mailLogKey(item.uid), value: JSON.stringify(rest) } });
  }
  if (cleared.length) {
    const error = await putWithRetry(store, cleared.map((c) => c.entry), sleep);
    if (error) summary.logFailure = { uids: cleared.map((c) => c.uid), message: error?.message || String(error) };
  }
  return summary;
}
