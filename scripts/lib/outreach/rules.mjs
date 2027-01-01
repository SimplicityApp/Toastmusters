/**
 * Whether a club may be written to, and when to stop. Pure functions: each
 * returns the reasons against, in words a person can act on, so the shortlist,
 * the approval and the moment of sending all give the same answer.
 *
 * Refusing is the default. Where these rules come from, with links, is in
 * docs/OUTREACH.md; they are a careful reading, not legal advice.
 */

import { hostOf } from './normalize.mjs';

export const LIMITS = Object.freeze({
  // Cold messages, all campaigns together.
  coldPerDay: 5,
  coldPerWeek: 15,
  // One first message and at most two follow-ups, then silence.
  maxSteps: 3,
  followUpAfterDays: 7,
  // From the last message of any other campaign. A warm one waits the short time
  // only when the club has answered that last message (ANSWERS).
  coldCooldownDays: 180,
  warmUnansweredCooldownDays: 180,
  warmCooldownDays: 30,
  // How long "I looked at their page" stays true.
  checkedWithinDays: 90,
  // Canada's law counts two years from a purchase and six months from an
  // inquiry; these stop a little short of both.
  customerDays: 720,
  inquiryDays: 180,
  // Contacts of clubs that never answered are deleted after this.
  retentionMonths: 12,
});

/**
 * The outcomes that are an answer: a person at the club turned to us. Not a
 * bounce; not a stop or a decline, which end it for good; and not adding, using
 * or buying the app, which a club does without a word to us.
 */
export const ANSWERS = Object.freeze(['replied', 'referred', 'demo_booked']);

/** How many of each stop all cold sending until a person has looked. */
export const PAUSE_AT = Object.freeze({ complained: 1, bounced: 2, opted_out: 3 });

const DAY_MS = 86_400_000;

/** Whole days from an ISO date or time to `now`. */
export const daysSince = (iso, now) => Math.floor((now.getTime() - new Date(iso).getTime()) / DAY_MS);

// Where an address a club publishes may be written to without asking first.
// A country that is not here needs a yes: either its law wants one (Germany,
// and the UK for unincorporated clubs) or nobody has checked.
const PUBLISHED_ALLOWED = new Map([
  ['CA', 'any'],
  ['US', 'any'],
  // Generic inboxes on the organisation's own domain only.
  ['FR', 'own_domain'],
]);

const SHARED_MAIL_HOSTS = /^(gmail|googlemail|hotmail|outlook|live|msn|yahoo|ymail|icloud|me|mac|aol|gmx|web|proton|protonmail|laposte|orange|free|wanadoo|sfr|bbox|videotron|bell|sympatico)\./;

const DIRECTORY = /(^|\.)toastmasters\.org$/;
// The host most clubs use. Its footer refuses solicitation on every club's page.
const FREE_TOAST_HOST = /(^|\.)toastmastersclubs\.org$/;

function publishedProblems(contact, club, now) {
  if (contact.kind === 'personal' || contact.kind === 'event') {
    return ["it is a person's own address, not one the club publishes for itself; it needs that person's yes"];
  }
  const problems = [];
  const mailHost = contact.kind === 'form' ? null : contact.address.split('@')[1];
  const comesFrom = (site) => [hostOf(contact.source), hostOf(contact.address), mailHost].some((host) => site.test(host ?? ''));
  if (comesFrom(DIRECTORY)) problems.push('it comes from toastmasters.org, whose terms refuse solicitation and commercial use');
  if (comesFrom(FREE_TOAST_HOST)) problems.push('it comes from a toastmastersclubs.org page, whose footer refuses solicitation');
  if (daysSince(contact.basis_on, now) > LIMITS.checkedWithinDays) {
    problems.push(`the page was last checked on ${contact.basis_on}; look again (every ${LIMITS.checkedWithinDays} days)`);
  }
  const allowed = PUBLISHED_ALLOWED.get(club.country);
  if (!club.country) problems.push("the club's country is not recorded, so the rules that apply are unknown");
  else if (!allowed) problems.push(`in ${club.country} a published address is not enough (or not checked yet); it needs the club's yes`);
  else if (allowed === 'own_domain' && contact.kind !== 'form' && SHARED_MAIL_HOSTS.test(mailHost)) {
    problems.push(`in ${club.country} only a general inbox on the club's own domain may be written to unasked`);
  }
  return problems;
}

/** Why this contact may not be written to. Empty when it may. */
export function contactProblems(contact, club, { suppressed = new Map(), now = new Date() } = {}) {
  if (suppressed.has(contact.address)) return ['it is on the do-not-write list'];
  switch (contact.basis) {
    case 'express':
      return [];
    case 'customer':
      return daysSince(contact.basis_on, now) > LIMITS.customerDays ? [`the purchase of ${contact.basis_on} is too long ago to rely on`] : [];
    case 'inquiry':
      return daysSince(contact.basis_on, now) > LIMITS.inquiryDays ? [`the inquiry of ${contact.basis_on} is too long ago to rely on`] : [];
    case 'published':
      return publishedProblems(contact, club, now);
    default:
      return ['nothing is recorded that lets us write to it'];
  }
}

const USES_THE_TIMER = new Set(['active', 'known', 'lapsed']);
export const usesTheTimer = (club) => USES_THE_TIMER.has(club.usage);
/** "It times its meetings with this" is true of these, and not of a club that stopped. */
export const usesTheTimerNow = (club) => usesTheTimer(club) && club.usage !== 'lapsed';
/** Uses it, or at least added it: not a stranger, and not ours to name. */
export const knowsTheTimer = (club) => usesTheTimer(club) || club.usage === 'signed_up';

/**
 * Why other clubs may not be told this club's name, or null when they may. Its
 * yes ends when it asks to be left alone, and when it closes.
 */
export function namingProblem(club) {
  if (club.do_not_contact_on) return 'asked to be left alone, which takes back a yes to being named';
  if (club.closed_on) return 'has closed';
  return club.reference_status === 'approved' ? null : 'has not agreed to be named';
}

/** How long a club is left in peace after the last message, which it may have answered since. */
function cooldownDays(kind, answered) {
  if (kind === 'cold') return LIMITS.coldCooldownDays;
  return answered ? LIMITS.warmCooldownDays : LIMITS.warmUnansweredCooldownDays;
}

/**
 * Why this club may not be approached at all, whatever the route.
 *
 * @param {{kind: string, lastOther?: {at: string, answered: boolean}|null, now?: Date}} options
 *   lastOther: the last message from outside this campaign, from lastWrittenTo
 */
export function clubProblems(club, { kind, lastOther = null, now = new Date() }) {
  const problems = [];
  if (club.do_not_contact_on) problems.push(`do not contact (${club.do_not_contact_reason}, ${club.do_not_contact_on})`);
  if (club.closed_on) problems.push(`closed (${club.closed_on})`);
  if (kind === 'cold' && knowsTheTimer(club)) {
    problems.push(`${usesTheTimer(club) ? 'already uses the timer' : 'someone from it added the timer'}, so it is not a cold club`);
  }
  if (lastOther) {
    const cooldown = cooldownDays(kind, lastOther.answered);
    const silence = kind === 'cold' || lastOther.answered ? '' : ', and no answer is recorded since';
    if (daysSince(lastOther.at, now) < cooldown) problems.push(`written to on ${lastOther.at.slice(0, 10)}, less than ${cooldown} days ago${silence}`);
  }
  return problems;
}

/** Whether a person has checked lately that the club still meets as recorded. */
export function verificationProblems(club, now = new Date()) {
  if (!club.verified_on) return ['nobody has checked that the club still exists and meets as recorded'];
  return daysSince(club.verified_on, now) > LIMITS.checkedWithinDays
    ? [`its details were last checked on ${club.verified_on}; look again (every ${LIMITS.checkedWithinDays} days)`]
    : [];
}

/** The line every message carries about Toastmasters International. */
export const DISCLAIMER = 'Toastmusters Timer is an independent tool, not affiliated with or endorsed by Toastmasters International.';

const ENDORSEMENT =
  /\b(endorsed|approved|recommended|sponsored|certified|authori[sz]ed)\s+by\s+(toastmasters|district|division|area)\b|\bofficial\s+(\w+\s+)?(timer|partner|app|tool)\b|\bon behalf of\s+(toastmasters|district|division|area)\b|\bpartner(s|ed|ship)?\s+(of|with)\s+(toastmasters|district)\b/i;

/** What is wrong with the words, whoever they go to. */
export function wordingProblems(text) {
  const problems = [];
  const left = text.match(/\{[a-z_]+\}/gi);
  if (left) problems.push(`unfilled: ${[...new Set(left)].join(', ')}`);
  const claim = text.replaceAll(DISCLAIMER, '').match(ENDORSEMENT);
  if (claim) problems.push(`"${claim[0]}" reads as an endorsement nobody gave`);
  return problems;
}

/**
 * Whether what came back since the last look is bad enough to stop.
 *
 * @param {{complained?: number, bounced?: number, opted_out?: number}} counts
 * @returns {string|null} the reason, or null
 */
export function pauseReason(counts) {
  const words = { complained: 'marked as spam', bounced: 'bounced', opted_out: 'asked to stop' };
  const over = Object.entries(PAUSE_AT).filter(([kind, limit]) => (counts[kind] ?? 0) >= limit);
  return over.length ? over.map(([kind]) => `${counts[kind]} ${words[kind]}`).join(', ') : null;
}
