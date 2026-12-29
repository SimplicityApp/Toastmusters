/**
 * The clubs near one that already uses the timer, best first, with the reasons.
 *
 * "Near" is social before it is geographic: clubs of one area meet each other
 * at contests whatever the distance. It ranks only clubs already in the ledger
 * and fetches nothing: the Toastmasters directory's terms refuse robots and
 * commercial use (docs/OUTREACH.md).
 */

import { lastWrittenTo, listClubs, listContacts, suppressedAddresses } from './ledger.mjs';
import { sameTown } from './normalize.mjs';
import { clubProblems, contactProblems, usesTheTimer, usesTheTimerNow, verificationProblems } from './rules.mjs';

/** Great-circle distance in kilometres. */
export function distanceKm(a, b) {
  const rad = (degrees) => (degrees * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const LANGUAGE_NAMES = new Intl.DisplayNames(['en'], { type: 'language' });
const hasPlace = (club) => club.lat !== null && club.lon !== null;
const same = (a, b, field) => Boolean(a[field]) && a[field] === b[field];

/** The closest tie between two clubs, up to 40 points, or null when there is none. */
function nearness(reference, club) {
  const ties = [];
  if (same(reference, club, 'district')) {
    if (same(reference, club, 'division') && same(reference, club, 'area')) ties.push([40, `same area (District ${club.district}, ${club.division}${club.area})`]);
    else if (same(reference, club, 'division')) ties.push([32, `same division (District ${club.district}, ${club.division})`]);
    else ties.push([25, `same district (${club.district})`]);
  }
  if (hasPlace(reference) && hasPlace(club)) {
    const km = Math.round(distanceKm(reference, club));
    const points = km <= 15 ? 35 : km <= 50 ? 28 : km <= 150 ? 15 : 0;
    if (points) ties.push([points, `${km} km away`]);
  } else if (same(reference, club, 'country') && sameTown(reference, club)) {
    ties.push([30, `same city (${club.city})`]);
  }
  if (!ties.length) return null;
  ties.sort((a, b) => b[0] - a[0]);
  return { points: ties[0][0], why: ties.map(([, why]) => why) };
}

const isOnline = (club) => club.format === 'online' || club.format === 'hybrid';

/** Score one club against the reference: points out of 100, why, how to reach it, what is unsure. */
export function scoreClub(reference, club, { contacts, warmPaths = [], suppressed = new Map(), now = new Date() }) {
  const near = nearness(reference, club) ?? (warmPaths.length ? { points: 0, why: [] } : null);
  if (!near) return null;
  let score = near.points;
  const why = [...near.why];
  const unsure = [];
  const add = (points, reason) => {
    score += points;
    why.push(reason);
  };

  if (warmPaths.length) add(10, `known link: ${warmPaths[0]}`);

  const ours = new Set(reference.languages.split(',').filter(Boolean));
  const theirs = club.languages.split(',').filter(Boolean);
  const shared = theirs.filter((code) => ours.has(code));
  if (shared.length) add(10, `both in ${shared.map((code) => LANGUAGE_NAMES.of(code)).join(' and ')}`);
  else unsure.push(theirs.length && ours.size ? `no shared language (${club.languages})` : 'language not recorded');

  if (isOnline(club)) add(10, `meets ${club.format}`);
  if (club.format !== 'unknown' && club.format === reference.format) add(5, 'same meeting format');
  if (club.format === 'unknown') unsure.push('meeting format not recorded');
  if (club.club_type !== 'unknown' && club.club_type === reference.club_type) add(5, `both ${club.club_type} clubs`);

  // Warm before cold: an introduction, then turning up, and email last.
  const routes = [];
  if (reference.reference_status === 'approved') routes.push(`introduction by ${reference.name}`);
  if (club.meeting) routes.push(isOnline(club) ? 'visit online as a guest' : 'visit as a guest');
  const checked = contacts.map((contact) => ({ contact, problems: contactProblems(contact, club, { suppressed, now }) }));
  const open = checked.find((entry) => !entry.problems.length);
  if (open) {
    add(10, 'has an address we may write to');
    routes.push(open.contact.kind === 'form' ? "the club's own form" : 'email');
  } else if (checked.length) {
    add(3, 'has an address, not cleared for writing');
    unsure.push(`email: ${checked[0].problems[0]}`);
  }

  const stale = verificationProblems(club, now);
  if (stale.length) unsure.push(stale[0]);
  else add(5, 'details checked lately');
  if (reference.reference_status === 'approved') add(5, 'the reference club agreed to be named');

  return { club, score, why, routes, unsure, mayEmail: Boolean(open) };
}

/**
 * @param {Object} reference - a club from getClub
 * @returns {{candidates: Array, excluded: Array}} both as scoreClub gives them, and why for the excluded ones
 */
export function nearbyClubs(db, reference, { now = new Date() } = {}) {
  if (!usesTheTimer(reference)) throw new Error(`${reference.name} is not known to use the timer, so it can't be a reference club. If it does use it, run: set ${reference.id} usage=active`);
  const suppressed = suppressedAddresses(db);
  const inPlay = new Set(
    db.prepare("SELECT DISTINCT m.club_id FROM messages m JOIN campaigns c ON c.id = m.campaign_id WHERE c.status <> 'closed' AND m.status IN ('draft', 'approved')").all().map((row) => row.club_id)
  );
  const warm = db.prepare("SELECT club_id, related_club_id, note FROM evidence WHERE kind = 'warm_path' AND ? IN (club_id, related_club_id)").all(reference.id);

  const candidates = [];
  const excluded = [];
  for (const club of listClubs(db)) {
    if (club.id === reference.id) continue;
    const contacts = listContacts(db, club.id);
    const warmPaths = warm.filter((row) => row.club_id === club.id || row.related_club_id === club.id).map((row) => row.note);
    const scored = scoreClub(reference, club, { contacts, warmPaths, suppressed, now });
    if (!scored) continue;
    const problems = clubProblems(club, { kind: 'cold', lastOtherOutreachAt: lastWrittenTo(db, club.id), now });
    if (inPlay.has(club.id)) problems.push('already in an open campaign');
    if (!club.meeting && !contacts.length && !club.website) problems.push('no public way to reach it');
    if (problems.length) excluded.push({ ...scored, reason: problems.join('; ') });
    else candidates.push(scored);
  }
  candidates.sort((a, b) => b.score - a.score || a.club.name.localeCompare(b.club.name));
  return { candidates, excluded };
}

/**
 * The clubs that could be a reference, the one with the most clubs around it
 * first: where to start. One that stopped using the timer is no example.
 *
 * @returns {Array<{club: Object, candidates: number, mayEmail: number}>}
 */
export const referenceChoices = (db, { now = new Date() } = {}) =>
  shortlists(db, now).map(({ reference, candidates }) => ({ club: reference, candidates: candidates.length, mayEmail: candidates.filter((entry) => entry.mayEmail).length }));

/** Each club that could be a reference with the clubs around it, the longest list first. */
const shortlists = (db, now) =>
  listClubs(db)
    .filter((club) => usesTheTimerNow(club) && !clubProblems(club, { kind: 'warm', now }).length)
    .map((reference) => ({ reference, ...nearbyClubs(db, reference, { now }) }))
    .sort((a, b) => b.candidates.length - a.candidates.length || a.reference.name.localeCompare(b.reference.name));

/**
 * The same seen from the other side: which clubs that use the timer each club
 * is near, the best one to go through first. Nearness stays true of a club that
 * is left out of a shortlist, so those are here too.
 *
 * @returns {Map<number, Array<{reference: Object, score: number, why: string[], routes: string[], unsure: string[]}>>}
 *   by club id; a club near none of them is not in it
 */
export function leadsByClub(db, { now = new Date() } = {}) {
  const leads = new Map();
  for (const { reference, candidates, excluded } of shortlists(db, now)) {
    for (const { club, score, why, routes, unsure } of [...candidates, ...excluded]) leads.set(club.id, [...(leads.get(club.id) ?? []), { reference, score, why, routes, unsure }]);
  }
  for (const list of leads.values()) list.sort((a, b) => b.score - a.score);
  return leads;
}
