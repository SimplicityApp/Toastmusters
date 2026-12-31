/**
 * A campaign from picking clubs to its result. It never sends anything: it
 * writes the messages, holds them until the owner approves the exact words and
 * recipients, says which may go today, and records what the owner sent by hand
 * and what came back.
 */

import crypto from 'node:crypto';
import { isEmailish } from '../../../worker/email.js';
import { inTransaction } from './db.mjs';
import {
  clubsSharingAddress, getClub, getContact, getSetting, lastWrittenTo, listClubs, listContacts, listIdentities, setSetting, stopClub, suppress, suppressedAddresses,
  updateClub,
} from './ledger.mjs';
import { foldText, placeOf, townOf } from './normalize.mjs';
import { DISCLAIMER, LIMITS, clubProblems, contactProblems, daysSince, knowsTheTimer, namingProblem, pauseReason, usesTheTimer, usesTheTimerNow, verificationProblems, wordingProblems } from './rules.mjs';

/** What every message says about its sender. All of it is required (CASL, CAN-SPAM). */
export const SENDER_SETTINGS = Object.freeze({
  sender_name: 'who signs the messages',
  business_name: 'the business it is sent for',
  postal_address: 'its mailing address',
  sender_address: 'the address warm messages are sent from, which must answer',
  cold_sender_address: 'the address cold messages are sent from, not on toastmusters.com, which must answer',
});
export const SENDER_ADDRESSES = Object.freeze({ warm: 'sender_address', cold: 'cold_sender_address' });

// Cold mail that draws complaints must not touch the domain that sends club
// admin links and announcements.
const PRODUCT_DOMAIN = /(^|\.)toastmusters\.com$/i;

// Short enough that `outreach_<id>` is still a source the website keeps
// (entrySource.js stops at 48 characters).
const CAMPAIGN_ID = /^[a-z0-9][a-z0-9-]{1,38}$/;
const WRITTEN = "('email', 'form')";

/** The address a campaign's messages come from: cold ones have their own. */
export const senderAddress = (db, kind) => getSetting(db, SENDER_ADDRESSES[kind]);

export function senderProblems(db, kind) {
  const setting = SENDER_ADDRESSES[kind];
  const isOtherKind = (name) => name !== setting && Object.values(SENDER_ADDRESSES).includes(name);
  const problems = Object.entries(SENDER_SETTINGS)
    .filter(([name]) => !isOtherKind(name) && !getSetting(db, name))
    .map(([name, what]) => `the setting ${name} is missing (${what})`);
  const address = senderAddress(db, kind);
  if (address && !isEmailish(address)) problems.push(`${setting} must be an address alone, like sam@example.com: ${address}`);
  if (kind === 'cold' && address && PRODUCT_DOMAIN.test(address.split('@')[1] ?? '')) {
    problems.push(`cold messages can't come from ${address.split('@')[1]}: it carries club admin links and announcements`);
  }
  return problems;
}

export function getCampaign(db, id) {
  const campaign = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id);
  if (!campaign) throw new Error(`No campaign "${id}".`);
  return { ...campaign, steps: JSON.parse(campaign.template) };
}

const namesReference = (steps) => /\{reference(_place)?\}/.test(JSON.stringify(steps));

export function createCampaign(db, { id, name, kind, referenceClubId = null, steps }, now = new Date()) {
  if (!CAMPAIGN_ID.test(String(id ?? ''))) throw new Error('A campaign id is 2 to 39 small letters, digits and "-".');
  if (db.prepare('SELECT 1 FROM campaigns WHERE id = ?').get(id)) throw new Error(`There is already a campaign "${id}".`);
  if (kind !== 'cold' && kind !== 'warm') throw new Error('A campaign is "cold" or "warm".');
  if (!Array.isArray(steps) || !steps.length || steps.length > LIMITS.maxSteps) throw new Error(`A campaign has 1 to ${LIMITS.maxSteps} messages per club.`);
  if (!steps.every((step) => step?.subject?.trim() && step?.body?.trim())) throw new Error('Every message needs a subject and a body.');
  const names = namesReference(steps);
  if (referenceClubId !== null) {
    const reference = getClub(db, referenceClubId);
    if (!reference || !usesTheTimer(reference)) throw new Error('A reference club must be one that uses the timer.');
    // One that wants no part in this, or is gone, can't introduce anyone either.
    if (reference.do_not_contact_on || reference.closed_on) throw new Error(`${reference.name} can't be a reference club: it ${namingProblem(reference)}.`);
    if (names && namingProblem(reference)) throw new Error(`The template names the reference club, and ${reference.name} ${namingProblem(reference)} to other clubs.`);
    if (names && !usesTheTimerNow(reference)) throw new Error(`The template says the reference club uses the timer, and ${reference.name} has stopped.`);
  } else if (names) throw new Error('The template names a reference club, and this campaign has none.');
  db.prepare('INSERT INTO campaigns (id, name, kind, reference_club_id, template, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id, name || id, kind, referenceClubId, JSON.stringify(steps), now.toISOString()
  );
  return getCampaign(db, id);
}

// ---------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------

/** Why this club is getting the message, for its footer. */
function whyThem(contact) {
  return {
    express: 'You asked me to write to you.',
    customer: 'Your club is a customer.',
    inquiry: 'You wrote to me about the timer.',
    published: `Your club publishes this address at ${contact.source}.`,
  }[contact.basis];
}

/** Who sends it, why them, and how to stop: every message ends with this, word for word. */
function footerFor(db, contact, kind) {
  return [
    '--',
    `${getSetting(db, 'sender_name')}, ${getSetting(db, 'business_name')}, ${getSetting(db, 'postal_address')}, ${senderAddress(db, kind)}`,
    DISCLAIMER,
    `${whyThem(contact)} Reply "stop" and I won't write to your club again.`,
  ].join('\n');
}

function render(db, campaign, step, club, contact, hook) {
  const reference = campaign.reference_club_id ? getClub(db, campaign.reference_club_id) : null;
  const values = {
    club: club.name,
    city: townOf(club).city,
    hook,
    reference: reference?.name ?? '',
    reference_place: reference ? placeOf(reference) : '',
    sender: getSetting(db, 'sender_name') ?? '',
    link: `https://www.toastmusters.com/?source=outreach_${campaign.id}`,
  };
  // An empty value stays a visible {placeholder}, which approval refuses.
  const fill = (text) => text.replace(/\{([a-z_]+)\}/g, (whole, name) => values[name]?.trim() || whole);
  return { subject: fill(step.subject).trim(), body: `${fill(step.body).trim()}\n\n${footerFor(db, contact, campaign.kind)}` };
}

/** What was approved, exactly: change the address or a word and it no longer matches. */
export const messageHash = (address, subject, body) => crypto.createHash('sha256').update(JSON.stringify([address, subject, body])).digest('hex');

// Clubs a message may not name: they use or added the timer and never agreed to
// it, or their yes has ended. The full name always counts, also one the club had
// before a merge. The short one ("Harbour Lights") does too, unless it is a
// common word: a few letters ("Up Club") or the club's own town.
function namesWithoutPermission(db, text, recipientId) {
  const words = ` ${foldText(text)} `;
  const says = (name) => words.includes(` ${name} `);
  const isCommon = (row) => row.name_key.length <= 3 || ` ${foldText(placeOf(row))} `.includes(` ${row.name_key} `);
  const named = new Set(listIdentities(db).filter((row) => says(foldText(row.name)) || (!isCommon(row) && says(row.name_key))).map((row) => row.id));
  return listClubs(db)
    .filter((club) => named.has(club.id) && club.id !== recipientId && (knowsTheTimer(club) || club.reference_status === 'approved') && namingProblem(club))
    .map((club) => `it seems to name ${club.name}, which ${namingProblem(club)}`);
}

/** Everything against sending one message, checked again every time it matters. */
export function messageProblems(db, message, campaign, { suppressed = suppressedAddresses(db), now = new Date() } = {}) {
  const club = getClub(db, message.club_id);
  const contact = message.contact_id ? getContact(db, message.contact_id) : null;
  const problems = clubProblems(club, { kind: campaign.kind, lastOtherOutreachAt: lastWrittenTo(db, club.id, { exceptCampaign: campaign.id }), now });
  if (campaign.kind === 'cold') problems.push(...verificationProblems(club, now));
  // Permission can be taken back after a campaign has begun, and a stop takes it back too.
  if (campaign.reference_club_id && namesReference(campaign.steps)) {
    const reference = getClub(db, campaign.reference_club_id);
    if (reference.reference_status !== 'approved') problems.push(`the campaign names ${reference.name}, which no longer agrees to be named`);
    else if (namingProblem(reference)) problems.push(`the campaign names ${reference.name}, which ${namingProblem(reference)}`);
    if (!usesTheTimerNow(reference)) problems.push(`the campaign says ${reference.name} uses the timer, and it has stopped`);
  }
  // Two clubs in the ledger with one inbox are one reader.
  for (const other of clubsSharingAddress(db, club.id)) {
    if (other.do_not_contact_on) problems.push(`${other.name}, which has the same address, asked not to be contacted`);
    if (db.prepare("SELECT 1 FROM messages WHERE campaign_id = ? AND club_id = ? AND status <> 'dropped'").get(campaign.id, other.id)) problems.push(`${other.name}, which has the same address, is in this campaign too`);
  }
  let written = message.body;
  if (!contact) problems.push('its contact is gone');
  else {
    // A stop under any of the club's addresses counts for the club; a bounce only for its own address.
    const stopped = (other) => suppressed.has(other.address) && suppressed.get(other.address) !== 'bounced';
    if (listContacts(db, club.id).some((other) => stopped(other) && other.id !== contact.id)) problems.push('another address of this club is on the do-not-write list');
    const footer = footerFor(db, contact, campaign.kind);
    if (message.body.endsWith(footer)) written = message.body.slice(0, -footer.length);
    else problems.push('its last lines (who sends it, why them, how to stop) are missing or out of date; take the club out and pick it again');
    problems.push(...contactProblems(contact, club, { suppressed, now }));
    // Or the cold limits could be walked around by calling a campaign warm.
    if (campaign.kind === 'warm' && contact.basis === 'published' && !knowsTheTimer(club)) problems.push('this club does not know us, so it belongs in a cold campaign');
  }
  // Our own last lines are left out: they hold a postal address and a disclaimer.
  const text = `${message.subject}\n${written}`;
  problems.push(...wordingProblems(text), ...namesWithoutPermission(db, text, club.id));
  return problems;
}

// ---------------------------------------------------------------------------
// Pick, approve, send by hand
// ---------------------------------------------------------------------------

/**
 * Put one club into a campaign and write its messages, as drafts.
 *
 * `hook` is the sentence only this club could get: the real reason we thought
 * of them. Without one there is no reason to write.
 */
export function pickClub(db, campaignId, clubId, { hook, contactId = null }, now = new Date()) {
  const campaign = getCampaign(db, campaignId);
  if (campaign.status === 'closed') throw new Error(`Campaign ${campaignId} is closed.`);
  const settings = senderProblems(db, campaign.kind);
  if (settings.length) throw new Error(`Set up the sender first: ${settings.join('; ')}.`);
  if (String(hook ?? '').trim().length < 20) throw new Error('Write a hook: one sentence on why this club, that no other club could get.');

  const club = getClub(db, clubId);
  if (db.prepare('SELECT 1 FROM messages WHERE campaign_id = ? AND club_id = ?').get(campaignId, clubId)) throw new Error(`${club.name} is already in ${campaignId}.`);
  const suppressed = suppressedAddresses(db);
  const contacts = listContacts(db, clubId).filter((contact) => contactId === null || contact.id === contactId);
  if (!contacts.length) throw new Error(`${club.name} has no ${contactId === null ? 'contact' : `contact ${contactId}`} in the ledger.`);
  const contact = contacts.find((entry) => !contactProblems(entry, club, { suppressed, now }).length);
  if (!contact) {
    const why = contacts.map((entry) => `${entry.address}: ${contactProblems(entry, club, { suppressed, now }).join('; ')}`);
    throw new Error(`${club.name} can't be written to. ${why.join('. ')}.`);
  }

  return inTransaction(db, () =>
    campaign.steps.map((step, index) => {
      const { subject, body } = render(db, campaign, step, club, contact, hook.trim());
      const message = { club_id: clubId, contact_id: contact.id, subject, body };
      const problems = messageProblems(db, message, campaign, { suppressed, now });
      if (problems.length) throw new Error(`${club.name}, message ${index + 1}: ${problems.join('; ')}.`);
      const { lastInsertRowid } = db
        .prepare('INSERT INTO messages (campaign_id, club_id, contact_id, step, channel, subject, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(campaignId, clubId, contact.id, index + 1, contact.kind === 'form' ? 'form' : 'email', subject, body, now.toISOString());
      return Number(lastInsertRowid);
    })
  );
}

const messagesOf = (db, campaignId, status) =>
  db
    .prepare(
      `SELECT m.*, c.name AS club_name, k.address FROM messages m JOIN clubs c ON c.id = m.club_id LEFT JOIN contacts k ON k.id = m.contact_id
       WHERE m.campaign_id = ? AND m.status = ? ORDER BY m.club_id, m.step`
    )
    .all(campaignId, status);

/** The drafts waiting for approval, each with its hash and what stands against it. */
export function draftsToReview(db, campaignId, now = new Date()) {
  const campaign = getCampaign(db, campaignId);
  const suppressed = suppressedAddresses(db);
  return messagesOf(db, campaignId, 'draft').map((message) => ({
    ...message, hash: messageHash(message.address, message.subject, message.body), problems: messageProblems(db, message, campaign, { suppressed, now }),
  }));
}

/**
 * Approve exactly the drafts a person was shown. While they read, another
 * command can change a message, or put another one in its place: then nothing
 * is approved. One problem stops them all too.
 *
 * @param {{shown: Array<{id: number, hash: string}>, by: string}} approval
 *   shown: the messages as draftsToReview gave them when they were shown
 */
export function approveDrafts(db, campaignId, { shown, by }, now = new Date()) {
  if (!String(by ?? '').trim()) throw new Error('An approval needs the name of the person who gave it.');
  return inTransaction(db, () => {
    const hashes = new Map(shown.map((message) => [message.id, message.hash]));
    const drafts = draftsToReview(db, campaignId, now).filter((message) => hashes.has(message.id));
    if (drafts.length !== shown.length) throw new Error('Not approved. Some of these messages are not drafts of this campaign any more. Review it again.');
    const changed = drafts.filter((message) => message.hash !== hashes.get(message.id));
    if (changed.length) throw new Error(`Not approved. Message ${changed.map((message) => message.id).join(' and ')} changed after it was shown. Review it again.`);
    const bad = drafts.filter((message) => message.problems.length);
    if (bad.length) throw new Error(`Not approved. ${bad.map((message) => `${message.club_name}: ${message.problems.join('; ')}`).join('. ')}.`);
    for (const message of drafts) {
      db.prepare("UPDATE messages SET status = 'approved', approved_hash = ?, approved_by = ?, approved_at = ? WHERE id = ?").run(message.hash, by.trim(), now.toISOString(), message.id);
    }
    return drafts.length;
  });
}

/**
 * Change a message's words; its last lines stay as they are. It is a draft
 * again until the new words are approved.
 */
export function editMessage(db, id, { subject, body }) {
  if (!subject?.trim() && !body?.trim()) throw new Error('Give a new subject, a new body, or both.');
  const message = db.prepare("SELECT * FROM messages WHERE id = ? AND status IN ('draft', 'approved')").get(id);
  if (!message) throw new Error(`Message ${id} is not waiting to be sent.`);
  db.prepare("UPDATE messages SET subject = ?, body = ?, status = 'draft', approved_hash = NULL, approved_by = NULL, approved_at = NULL WHERE id = ?").run(
    subject?.trim() || message.subject, body?.trim() ? withFooter(db, message, body) : message.body, id
  );
}

function withFooter(db, message, body) {
  const contact = getContact(db, message.contact_id);
  if (!contact) throw new Error("This message's contact is gone.");
  const footer = footerFor(db, contact, getCampaign(db, message.campaign_id).kind);
  const text = body.trim();
  return text.endsWith(footer) ? text : `${text}\n\n${footer}`;
}

/** Take a club out before anything went to it, as if it had never been picked. */
export function unpickClub(db, campaignId, clubId) {
  const club = getClub(db, clubId);
  if (db.prepare("SELECT 1 FROM messages WHERE campaign_id = ? AND club_id = ? AND status = 'sent'").get(campaignId, clubId)) {
    throw new Error(`${club.name} has already been written to in ${campaignId}. Record what came back with "outcome", or stop it with "stop".`);
  }
  const { changes } = db.prepare('DELETE FROM messages WHERE campaign_id = ? AND club_id = ?').run(campaignId, clubId);
  if (!changes) throw new Error(`${club.name} is not in ${campaignId}.`);
}

/** End a campaign. What was not sent never will be. */
export function closeCampaign(db, id) {
  getCampaign(db, id);
  return inTransaction(db, () => {
    db.prepare("UPDATE campaigns SET status = 'closed' WHERE id = ?").run(id);
    return Number(db.prepare("UPDATE messages SET status = 'dropped' WHERE campaign_id = ? AND status IN ('draft', 'approved')").run(id).changes);
  });
}

const coldSentSince = (db, since) =>
  db.prepare(`SELECT COUNT(*) AS n FROM messages m JOIN campaigns c ON c.id = m.campaign_id WHERE c.kind = 'cold' AND m.status = 'sent' AND m.channel IN ${WRITTEN} AND m.sent_at > ?`).get(since.toISOString()).n;

/** How many cold messages may still go now, under the daily and weekly limits. */
export function coldRoom(db, now = new Date()) {
  const day = LIMITS.coldPerDay - coldSentSince(db, new Date(now.getTime() - 86_400_000));
  const week = LIMITS.coldPerWeek - coldSentSince(db, new Date(now.getTime() - 7 * 86_400_000));
  return Math.max(0, Math.min(day, week));
}

/** Which approved messages may go now, and why the others wait. */
export function dueMessages(db, campaignId, now = new Date()) {
  const campaign = getCampaign(db, campaignId);
  if (campaign.status !== 'open') return { ready: [], waiting: [], stopped: 'the campaign is closed' };
  const pause = campaign.kind === 'cold' ? coldPause(db) : null;
  if (pause) return { ready: [], waiting: [], stopped: `cold outreach is paused: ${pause}` };
  const suppressed = suppressedAddresses(db);
  let room = campaign.kind === 'cold' ? coldRoom(db, now) : Infinity;
  const ready = [];
  const waiting = [];
  for (const message of messagesOf(db, campaignId, 'approved')) {
    const why = messageProblems(db, message, campaign, { suppressed, now });
    if (message.approved_hash !== messageHash(message.address, message.subject, message.body)) why.push('it changed after it was approved');
    if (message.step > 1) {
      const before = db.prepare('SELECT status, sent_at FROM messages WHERE campaign_id = ? AND club_id = ? AND step = ?').get(campaignId, message.club_id, message.step - 1);
      if (before?.status !== 'sent') why.push(`message ${message.step - 1} has not been sent`);
      else if (daysSince(before.sent_at, now) < LIMITS.followUpAfterDays) why.push(`follow-ups wait ${LIMITS.followUpAfterDays} days`);
    }
    if (!why.length && room <= 0) why.push(`the limit of ${LIMITS.coldPerDay} cold messages a day and ${LIMITS.coldPerWeek} a week is reached`);
    if (why.length) waiting.push({ ...message, why });
    else {
      ready.push(message);
      room -= 1;
    }
  }
  return { ready, waiting, stopped: null };
}

/** Record that the owner sent it. Only what `dueMessages` offers can be sent. */
export function markSent(db, id, now = new Date()) {
  const message = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  if (!message?.campaign_id) throw new Error(`No campaign message ${id}.`);
  const { ready, waiting, stopped } = dueMessages(db, message.campaign_id, now);
  if (!ready.some((entry) => entry.id === id)) {
    const why = stopped ?? waiting.find((entry) => entry.id === id)?.why.join('; ') ?? `it is ${message.status}`;
    throw new Error(`Message ${id} was not due (${why}). If it did go out, record it with "log".`);
  }
  db.prepare("UPDATE messages SET status = 'sent', sent_at = ? WHERE id = ?").run(now.toISOString(), id);
}

/** Outreach done outside a campaign: a visit, an introduction, an older email. */
export function logTouch(db, clubId, { channel, note, at }, now = new Date()) {
  db.prepare("INSERT INTO messages (club_id, channel, status, sent_at, note, created_at) VALUES (?, ?, 'sent', ?, ?, ?)").run(clubId, channel, at.toISOString(), note, now.toISOString());
}

// ---------------------------------------------------------------------------
// What came back
// ---------------------------------------------------------------------------

// How each ending is kept on the do-not-write list.
const STOPPED_AS = { complained: 'complained', opted_out: 'opted_out', declined: 'asked' };

const USAGE_AFTER = { installed: 'signed_up', first_timer_start: 'active', activated: 'active', pro_started: 'active' };

/**
 * Why all cold outreach is stopped, or null. Worked out from what was recorded
 * since a person last resumed it, across every cold campaign: they share a
 * sender, so a new campaign can't step around a pause. The day it happened
 * doesn't count here: a report found today and dated last week is news.
 */
export function coldPause(db) {
  const since = getSetting(db, 'cold_resumed_at') ?? '';
  const rows = db.prepare("SELECT o.kind, COUNT(*) AS n FROM outcomes o JOIN campaigns c ON c.id = o.campaign_id WHERE c.kind = 'cold' AND coalesce(o.recorded_at, o.at) > ? GROUP BY o.kind").all(since);
  return pauseReason(Object.fromEntries(rows.map((row) => [row.kind, row.n])));
}

/**
 * Record what a club did, and act on it: a stop is honoured for good, and the
 * rest of the sequence is dropped.
 *
 * @param {{kind: string, note?: string, messageId?: number, address?: string, at?: Date}} outcome
 *   at: when it happened, if that is not now, when it is written down
 * @returns {{paused: string|null}} why cold outreach is now paused, if it is
 */
export function recordOutcome(db, clubId, { kind, note = null, messageId = null, address = null, at = null }, now = new Date()) {
  const happened = at ?? now;
  const club = getClub(db, clubId);
  // The message it answers: the one named, else the last one sent to the club.
  const message = messageId
    ? db.prepare('SELECT * FROM messages WHERE id = ? AND club_id = ?').get(messageId, clubId)
    : db.prepare(`SELECT * FROM messages WHERE club_id = ? AND status = 'sent' AND campaign_id IS NOT NULL ORDER BY sent_at DESC, id DESC LIMIT 1`).get(clubId);
  if (messageId && !message) throw new Error(`Message ${messageId} did not go to ${club.name}.`);

  return inTransaction(db, () => {
    db.prepare('INSERT INTO outcomes (club_id, message_id, campaign_id, kind, note, at, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      clubId, message?.id ?? null, message?.campaign_id ?? null, kind, note, happened.toISOString(), now.toISOString()
    );
    // Whatever came back, a person answers it now, not the next message in line.
    db.prepare("UPDATE messages SET status = 'dropped' WHERE club_id = ? AND status IN ('draft', 'approved')").run(clubId);

    if (kind === 'bounced') {
      const contact = message?.contact_id ? getContact(db, message.contact_id) : null;
      const target = address ?? (contact && contact.kind !== 'form' ? contact.address : null);
      if (!target) throw new Error('Say which address bounced, with --address.');
      suppress(db, target, { reason: 'bounced', note }, happened);
    }
    if (kind === 'complained' || kind === 'opted_out' || kind === 'declined') {
      if (address) suppress(db, address, { reason: STOPPED_AS[kind], note }, happened);
      stopClub(db, clubId, { reason: kind, suppressAs: STOPPED_AS[kind], note }, happened);
    }
    // Adding the app says nothing new about a club that already used it.
    const usage = USAGE_AFTER[kind];
    if (usage && usage !== club.usage && (usage === 'active' || club.usage === 'unknown')) updateClub(db, clubId, { usage }, { now });

    return { paused: coldPause(db) };
  });
}

/**
 * Someone asked us to stop, by whatever way: an address, or a club. If we had
 * written to them it is also what came of that, so it counts towards a pause.
 *
 * @returns {{clubs: string[], paused: string|null}} the clubs now left alone
 */
export function recordStop(db, { address = null, clubId = null, note }, now = new Date()) {
  const ids = clubId === null ? suppress(db, address, { reason: 'asked', note }, now).clubs : [clubId, ...clubsSharingAddress(db, clubId).map((club) => club.id)];
  for (const id of ids) {
    const answered = db.prepare("SELECT 1 FROM outcomes WHERE club_id = ? AND kind IN ('opted_out', 'complained', 'declined')").get(id);
    const written = db.prepare("SELECT 1 FROM messages WHERE club_id = ? AND status = 'sent' AND campaign_id IS NOT NULL").get(id);
    if (written && !answered) recordOutcome(db, id, { kind: 'opted_out', note }, now);
    else stopClub(db, id, { reason: note }, now);
  }
  return { clubs: ids.map((id) => getClub(db, id).name), paused: coldPause(db) };
}

/** Start cold outreach again after a pause, once a person says what was wrong. */
export function resumeCold(db, note, now = new Date()) {
  if (!String(note ?? '').trim()) throw new Error('Say what was wrong and what changed.');
  const reason = coldPause(db);
  if (!reason) throw new Error('Cold outreach is not paused.');
  const log = getSetting(db, 'cold_pause_log');
  setSetting(db, 'cold_resumed_at', now.toISOString());
  setSetting(db, 'cold_pause_log', `${log ? `${log}\n` : ''}${now.toISOString().slice(0, 10)} ${reason}. Resumed: ${note.trim()}`);
}

/** A campaign in numbers: clubs, not opens. */
export function campaignReport(db, campaignId) {
  const campaign = getCampaign(db, campaignId);
  const status = Object.fromEntries(db.prepare('SELECT status, COUNT(*) AS n FROM messages WHERE campaign_id = ? GROUP BY status').all(campaignId).map((row) => [row.status, row.n]));
  const clubs = db.prepare("SELECT COUNT(DISTINCT club_id) AS n FROM messages WHERE campaign_id = ? AND status = 'sent'").get(campaignId).n;
  const outcomes = Object.fromEntries(db.prepare('SELECT kind, COUNT(DISTINCT club_id) AS n FROM outcomes WHERE campaign_id = ? GROUP BY kind').all(campaignId).map((row) => [row.kind, row.n]));
  return { campaign, status, clubsWrittenTo: clubs, outcomes };
}

/**
 * Delete the contacts of clubs that never answered and do not use the timer,
 * once nothing has happened with them for the retention period. The club and
 * the do-not-write list stay.
 */
export function purgeOldContacts(db, { apply = false, now = new Date() } = {}) {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - LIMITS.retentionMonths);
  const old = db
    .prepare(
      `SELECT k.id, c.name AS club_name FROM contacts k JOIN clubs c ON c.id = k.club_id
       WHERE c.usage = 'unknown' AND k.basis <> 'express' AND k.created_at < ? AND (k.basis_on IS NULL OR k.basis_on < ?)
         AND NOT EXISTS (SELECT 1 FROM outcomes o WHERE o.club_id = c.id AND o.kind NOT IN ('bounced', 'complained', 'opted_out', 'declined'))
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.club_id = c.id AND m.status = 'sent' AND m.sent_at >= ?)`
    )
    .all(cutoff.toISOString(), cutoff.toISOString().slice(0, 10), cutoff.toISOString());
  if (apply) inTransaction(db, () => old.forEach((row) => db.prepare('DELETE FROM contacts WHERE id = ?').run(row.id)));
  return old;
}
