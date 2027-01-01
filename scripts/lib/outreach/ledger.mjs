/**
 * Reading and writing the outreach ledger. Every write that states a fact
 * about a club or a contact goes through here, so the checks sit in one place.
 */

import { isEmailish, normalizeEmail } from '../../../worker/email.js';
import { inTransaction } from './db.mjs';
import { clubNumber, countryCode, divisionAndArea, foldText, hostOf, isoDate, languageCodes, localDay, nameKey } from './normalize.mjs';
import { ANSWERS } from './rules.mjs';

const CLUB_FIELDS = [
  'name', 'club_number', 'city', 'region', 'country', 'lat', 'lon', 'district', 'division', 'area', 'meeting',
  'format', 'languages', 'club_type', 'website', 'verified_on', 'usage', 'first_used_on', 'last_active_on',
  'reference_status', 'reference_note', 'reference_on', 'display_status', 'closed_on', 'follow_up_on', 'owner', 'notes',
];
const DATE_FIELDS = new Set(['verified_on', 'first_used_on', 'last_active_on', 'reference_on', 'closed_on', 'follow_up_on']);

/** What a column holds before anyone has said anything about it. */
const isBlank = (value) => value === null || value === undefined || value === '' || value === 'unknown';

function cleanClubField(name, value) {
  if (isBlank(value)) return null;
  if (name === 'club_number') {
    const number = clubNumber(value);
    if (!number) throw new Error(`Not a club number: ${value}`);
    return number;
  }
  if (name === 'country') {
    const code = countryCode(value);
    if (!code) throw new Error(`Not a country I know: ${value}`);
    return code;
  }
  if (name === 'lat' || name === 'lon') {
    const number = Number(value);
    if (!Number.isFinite(number)) throw new Error(`${name} must be a number: ${value}`);
    // City level only: about a kilometre, never a meeting address.
    return Math.round(number * 100) / 100;
  }
  if (name === 'languages') {
    const codes = languageCodes(value);
    if (!codes) throw new Error(`Not a language I know: ${value}`);
    return codes;
  }
  if (name === 'area' && divisionAndArea(value).area) return divisionAndArea(value).area;
  if (name === 'district' || name === 'division' || name === 'area') {
    return String(value).trim().toUpperCase().replace(/^(DISTRICT|DIVISION|DIV|AREA|D(?=\d))\s*/, '');
  }
  if (DATE_FIELDS.has(name)) {
    const date = isoDate(value);
    if (!date) throw new Error(`${name} must be a date like 2026-12-22: ${value}`);
    return date;
  }
  return String(value).trim();
}

/** Club facts as the ledger keeps them, blanks left out. Throws on one it can't read. */
export function clubFields(input) {
  const unknown = Object.keys(input).filter((name) => !CLUB_FIELDS.includes(name));
  if (unknown.length) throw new Error(`Not a club field: ${unknown.join(', ')}`);
  const fields = {};
  for (const name of CLUB_FIELDS) {
    const value = cleanClubField(name, input[name]);
    if (value !== null) fields[name] = value;
  }
  if (!fields.name) throw new Error('A club needs a name.');
  return fields;
}

export function getClub(db, id) {
  return db.prepare('SELECT c.*, s.status, s.last_outreach_at, s.last_reply_at FROM clubs c JOIN club_status s ON s.club_id = c.id WHERE c.id = ?').get(id) ?? null;
}

export function listClubs(db) {
  return db.prepare('SELECT c.*, s.status, s.last_outreach_at, s.last_reply_at FROM clubs c JOIN club_status s ON s.club_id = c.id ORDER BY c.name').all();
}

/**
 * Every row a club was ever filed under: the ledger's own, then those merged
 * into one of them, which carry the id of the club they are part of now and
 * `formerly`. What a list or a search brings in is matched on all of them, or a
 * merged club would come back as a new one, without its stop.
 */
export function listIdentities(db) {
  const clubs = listClubs(db);
  const byId = new Map(clubs.map((club) => [club.id, club]));
  const former = db.prepare('SELECT * FROM merged_clubs ORDER BY id').all().map((row) => {
    const club = byId.get(row.club_id);
    const { city, region, lat, lon } = row.city || row.lat !== null ? row : club;
    return {
      id: club.id, formerly: true, name: row.name, name_key: row.name_key, city, region, lat, lon, website: row.website,
      club_number: row.club_number ?? club.club_number, country: row.country ?? club.country, district: row.district ?? club.district,
    };
  });
  return [...clubs, ...former];
}

/** The rows merged into a club, oldest first. */
export const listMerged = (db, clubId) => db.prepare('SELECT * FROM merged_clubs WHERE club_id = ? ORDER BY id').all(clubId);

/** The row that had this id before a merge, and the club it is part of now, or null. */
export function mergedAway(db, oldId) {
  const row = db.prepare('SELECT * FROM merged_clubs WHERE old_id = ?').get(oldId);
  return row ? { row, club: getClub(db, row.club_id) } : null;
}

/**
 * The one club a person means: "12" is a ledger id, "#900015" a club number,
 * anything else its name. Throws when that is none, several, or what a club was
 * called before a merge, and says which clubs it may be, so a command never acts
 * on the wrong one.
 *
 * @param {{partOfName?: boolean}} options - partOfName: a part of one club's name
 *   will do. Only for a command that writes nothing, or shows the club and asks first
 */
export function findClub(db, query, { partOfName = false } = {}) {
  const given = String(query ?? '').trim();
  const merged = (name, club) => new Error(`${name} was merged into ${club.name}. Use its ledger id, ${club.id}.`);
  const none = () => new Error(`No club matches "${given}". Use its ledger id, #club-number or name; "clubs" lists them, and "import" adds clubs from a CSV file.`);
  if (/^\d+$/.test(given)) {
    const club = getClub(db, Number(given));
    const gone = club ? null : mergedAway(db, Number(given));
    if (gone) throw merged(gone.row.name, gone.club);
    if (!club) throw none();
    return club;
  }

  const isNumber = given.startsWith('#') && clubNumber(given) !== null;
  const wanted = isNumber ? clubNumber(given) : nameKey(given);
  const rows = wanted ? listIdentities(db) : [];
  // The whole name first, also one from before a merge: the club that had it
  // must not lose to another one whose name only holds it.
  const whole = rows.filter((row) => (isNumber ? row.club_number : row.name_key) === wanted);
  // Whole words only: "art" must not find Smart Speakers.
  const found = whole.length || isNumber ? whole : rows.filter((row) => ` ${row.name_key} `.includes(` ${wanted} `));
  // A club found by its own row and by one merged into it is one club. Its own row comes first.
  const clubs = found.filter((row, at) => found.findIndex((other) => other.id === row.id) === at);
  if (!clubs.length) throw none();
  if (clubs.length > 1) {
    const names = clubs.slice(0, 8).map((row) => {
      const club = getClub(db, row.id);
      return `${club.id} ${club.name}${club.city ? ` in ${club.city}` : ''}${row.formerly ? `, once filed as ${row.name}` : ''}`;
    });
    throw new Error(`"${given}" matches ${clubs.length} clubs: ${names.join('; ')}. Use the ledger id.`);
  }
  const club = getClub(db, clubs[0].id);
  if (clubs[0].formerly) throw merged(clubs[0].name, club);
  if (!whole.length && !partOfName) throw new Error(`No club is called "${given}". That is a part of the name ${club.name} (id ${club.id}). If you mean that club, use its id or its whole name.`);
  return club;
}

/** Whether one text holds all of the other, word for word: "Montreal QC" and "Montreal". */
function overlap(a, b) {
  const [x, y] = [` ${foldText(a)} `, ` ${foldText(b)} `];
  return x.includes(y) || y.includes(x);
}

/**
 * The id of the club already in the ledger that this row describes, or null.
 * Throws when it might be another club: its address filed under the wrong one
 * would send a message, or a stop, to the wrong people.
 */
function matchClub(db, fields) {
  const rows = listIdentities(db);
  const key = nameKey(fields.name);
  const byNumber = fields.club_number && (rows.find((row) => !row.formerly && row.club_number === fields.club_number) ?? rows.find((row) => row.club_number === fields.club_number));
  if (byNumber) {
    const { id } = byNumber;
    if (!rows.some((row) => row.id === id && overlap(row.name_key, key))) {
      throw new Error(`#${fields.club_number} is ${getClub(db, id).name} (id ${id}) in the ledger. If the club was renamed, run: set ${id} name="${fields.name}"`);
    }
    return id;
  }
  // Two clubs can share a name. Same name is the same club only when nothing
  // both rows state says otherwise.
  const agrees = (row, names) => names.every((name) => isBlank(row[name]) || isBlank(fields[name]) || row[name] === fields[name]);
  const sameName = rows.filter((row) => row.name_key === key && agrees(row, ['country', 'district']));
  const matches = sameName.filter((row) => agrees(row, ['club_number']));
  const ids = new Set(matches.map((row) => row.id));
  if (ids.size > 1) throw new Error(`"${fields.name}" matches ${ids.size} clubs in the ledger; give its club number.`);
  if (!ids.size) {
    // The number says this is not the club that row was merged into, and the name says it is.
    const former = sameName.find((row) => row.formerly);
    if (former) throw new Error(`a ${former.name} was merged into ${getClub(db, former.id).name} (id ${former.id}), which is #${former.club_number}, and this one is #${fields.club_number}. If they are two clubs, add this one on the page.`);
    return null;
  }
  const [match] = matches;
  if (fields.city && matches.every((row) => row.city && !overlap(row.city, fields.city))) {
    throw new Error(`there is already a ${match.name} in ${match.city} (id ${match.id}), and this one is in ${fields.city}. If they are two clubs, give both their club numbers.`);
  }
  return match.id;
}

/**
 * Add a club, or add to what we know of it. By default only blanks are filled;
 * `overwrite` lets the new values win. Blank values never erase anything.
 * `into` is for a caller that matched the row itself: the id of the club it
 * is, or null for one that is surely not in the ledger.
 *
 * @returns {{id: number, created: boolean, changed: string[], kept: string[]}}
 *   kept: fields where the new value differs and the old one stayed
 */
export function upsertClub(db, input, { overwrite = false, into, now = new Date() } = {}) {
  const fields = clubFields(input);
  const at = now.toISOString();
  const match = into === undefined ? matchClub(db, fields) : into;
  const existing = match ? getClub(db, match) : null;
  if (!existing) {
    const row = { ...fields, name_key: nameKey(fields.name), created_at: at, updated_at: at };
    const names = Object.keys(row);
    // SQLite would give the last id again once its row was merged away.
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO clubs (id, ${names.join(', ')})
         VALUES (1 + max((SELECT coalesce(max(id), 0) FROM clubs), (SELECT coalesce(max(old_id), 0) FROM merged_clubs)), ${names.map(() => '?').join(', ')})`
      )
      .run(...Object.values(row));
    return { id: Number(lastInsertRowid), created: true, changed: Object.keys(fields), kept: [] };
  }

  const changed = [];
  const kept = [];
  for (const [name, value] of Object.entries(fields)) {
    if (name === 'name' || existing[name] === value) continue;
    if (overwrite || isBlank(existing[name])) changed.push(name);
    else kept.push(name);
  }
  if (changed.length) updateClub(db, existing.id, Object.fromEntries(changed.map((name) => [name, fields[name]])), { now });
  return { id: existing.id, created: false, changed, kept };
}

/** The facts a change from the page leaves a history entry for. */
const WATCHED_FIELDS = ['usage', 'verified_on'];

/**
 * A change made on the outreach page. Like updateClub, but each change to
 * usage or verified_on is also written to the club's history, with the old and
 * the new value, in the same transaction: neither is saved without the other.
 * The new verified_on counts as a check as before (the "I looked at it today"
 * button sets it); the history entry itself is not a contact, a reply or
 * evidence, and nothing that counts those reads it.
 */
export function changeClubFromPage(db, id, input, { now = new Date() } = {}) {
  inTransaction(db, () => {
    const before = getClub(db, id);
    updateClub(db, id, input, { now });
    const after = getClub(db, id);
    for (const field of WATCHED_FIELDS) {
      if (before[field] === after[field]) continue;
      db.prepare('INSERT INTO club_edits (club_id, field, old_value, new_value, at) VALUES (?, ?, ?, ?, ?)').run(id, field, before[field], after[field], now.toISOString());
    }
  });
}

/** Set fields of one club. A null clears a field. */
export function updateClub(db, id, input, { now = new Date() } = {}) {
  const row = {};
  for (const [name, value] of Object.entries(input)) {
    if (!CLUB_FIELDS.includes(name)) throw new Error(`Not a club field: ${name}. There are ${CLUB_FIELDS.join(', ')}.`);
    if (name === 'name' && isBlank(value)) throw new Error('A club needs a name.');
    row[name] = value === null ? null : cleanClubField(name, value);
    if (row[name] === null) {
      const { dflt_value: fallback, notnull } = db.prepare('SELECT * FROM pragma_table_info(?) WHERE name = ?').get('clubs', name);
      row[name] = notnull && fallback ? fallback.replace(/^'|'$/g, '') : null;
    }
  }
  if (row.name) row.name_key = nameKey(row.name);
  const names = Object.keys(row);
  if (!names.length) return;
  db.prepare(`UPDATE clubs SET ${names.map((name) => `${name} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...Object.values(row), now.toISOString(), id);
}

// Whose address it is, from the kind that needs the most before we may write to it.
const STRICTER_KINDS = ['personal', 'event', 'officer_role'];

/**
 * What an address both rows hold becomes: the kept contact's known facts win
 * and its blanks come from the old one. Why we may write to it moves whole or
 * not at all: the basis, its note, its date and the page it was read on are
 * judged together, so one without the others could clear an address the rules
 * refuse. For the same reason the stricter word on whose address it is stands.
 *
 * @returns {{fill: Object, lost: Array<{note: string, on: string|null}>}}
 *   lost: what the merged contact no longer says, and the day it was true
 */
function mergedContact(old, kept) {
  const fill = {};
  const lost = [];
  for (const name of ['name', 'role', 'verified_on']) if (isBlank(kept[name]) && !isBlank(old[name])) fill[name] = old[name];
  if (kept.basis === 'unknown' && old.basis !== 'unknown') {
    Object.assign(fill, { basis: old.basis, basis_note: old.basis_note, basis_on: old.basis_on, source: old.source, verified_on: old.verified_on ?? kept.verified_on });
    if (old.source !== kept.source) lost.push({ note: `this row had it from ${kept.source}; its basis and source now come from the other row`, on: null });
  } else if (old.basis !== 'unknown' && (old.basis !== kept.basis || old.basis_note !== kept.basis_note || old.basis_on !== kept.basis_on)) {
    lost.push({ note: `the other row recorded basis ${old.basis} (${old.basis_note}), source ${old.source}; this row keeps ${kept.basis}`, on: old.basis_on });
  }
  const kind = STRICTER_KINDS.find((one) => one === kept.kind || one === old.kind) ?? kept.kind;
  if (kind !== kept.kind) {
    fill.kind = kind;
    lost.push({ note: `this row called it ${kept.kind}, the other row ${kind}, and the stricter one stands`, on: null });
  }
  return { fill, lost };
}

/**
 * Fold the contacts both rows hold into the kept ones. What loses is written
 * down as evidence, without the address: the note outlives the contact, which
 * "purge" deletes. Messages that went to the old contact point at the kept one.
 */
function mergeSharedContacts(db, fromId, intoId, now) {
  const pairs = db
    .prepare('SELECT old.id AS old_id, kept.id AS kept_id FROM contacts old JOIN contacts kept ON kept.address = old.address AND kept.club_id = ? WHERE old.club_id = ?')
    .all(intoId, fromId);
  for (const pair of pairs) {
    const [old, kept] = [getContact(db, pair.old_id), getContact(db, pair.kept_id)];
    const { fill, lost } = mergedContact(old, kept);
    for (const { note, on } of lost) addEvidence(db, intoId, { kind: 'other', note: `Merged contact ${kept.id}: ${note}.`, observedOn: on ?? now.toISOString() });
    const names = Object.keys(fill);
    if (names.length) db.prepare(`UPDATE contacts SET ${names.map((name) => `${name} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(fill), kept.id);
    db.prepare('UPDATE messages SET contact_id = ? WHERE contact_id = ?').run(kept.id, old.id);
    db.prepare('DELETE FROM contacts WHERE id = ?').run(old.id);
  }
}

/** Evidence both rows hold is one fact: the kept row takes the link and the source it lacked. */
function mergeSharedEvidence(db, fromId, intoId) {
  const pairs = db
    .prepare(
      `SELECT old.source_url AS url, old.related_club_id AS related, kept.id AS kept_id FROM evidence old
       JOIN evidence kept ON kept.club_id = ? AND kept.kind = old.kind AND kept.observed_on = old.observed_on AND kept.note = old.note WHERE old.club_id = ?`
    )
    .all(intoId, fromId);
  for (const { url, related, kept_id: keptId } of pairs) {
    const link = related === fromId || related === intoId ? null : related;
    db.prepare('UPDATE evidence SET source_url = coalesce(source_url, ?), related_club_id = coalesce(related_club_id, ?) WHERE id = ?').run(url, link, keptId);
  }
}

const REFERENCE_FIELDS = ['reference_status', 'reference_note', 'reference_on'];
const inBrackets = (...parts) => (parts.some(Boolean) ? ` (${parts.filter(Boolean).join(', ')})` : '');
const onNaming = (club) => `${club.reference_status}${inBrackets(club.reference_note, club.reference_on)}`;
const onStopping = (club) => `${club.do_not_contact_on}${inBrackets(club.do_not_contact_reason)}`;

/**
 * What the kept row will say, fact by fact. Its own facts win and its blanks
 * come from the other row, but a "no" to being named or shown wins from either
 * row: it was said to us, and a merge is no reason to forget it.
 *
 * @returns {{take: Object, changes: Array<{fact: string, value: string, taken: boolean, dropped: string|null}>}}
 */
function mergedFacts(from, into) {
  const take = {};
  const changes = [];
  for (const name of CLUB_FIELDS) {
    if (name === 'name' || name === 'notes' || REFERENCE_FIELDS.includes(name) || isBlank(from[name]) || from[name] === into[name]) continue;
    const taken = isBlank(into[name]) || (name === 'display_status' && from[name] === 'declined');
    if (taken) take[name] = from[name];
    const [value, other] = taken ? [from[name], into[name]] : [into[name], from[name]];
    changes.push({ fact: name, value, taken, dropped: isBlank(other) ? null : String(other) });
  }

  // Who said it and when belong to the answer, so they move with it.
  const answers = (club) => !isBlank(club.reference_status) || !isBlank(club.reference_note);
  if (answers(from) && onNaming(from) !== onNaming(into)) {
    const taken = into.reference_status !== 'declined' && (from.reference_status === 'declined' || !answers(into));
    if (taken) for (const name of REFERENCE_FIELDS) take[name] = from[name];
    const [row, other] = taken ? [from, into] : [into, from];
    changes.push({ fact: 'may be named', value: onNaming(row), taken, dropped: answers(other) ? onNaming(other) : null });
  }

  if (!isBlank(from.notes) && !(into.notes ?? '').includes(from.notes)) {
    take.notes = isBlank(into.notes) ? from.notes : `${into.notes} | From "${from.name}": ${from.notes}`;
    changes.push({ fact: 'notes', value: from.notes, taken: true, dropped: null });
  }

  if (from.do_not_contact_on) {
    const taken = !into.do_not_contact_on;
    changes.push({ fact: 'left alone since', value: onStopping(taken ? from : into), taken, dropped: taken || onStopping(from) === onStopping(into) ? null : onStopping(from) });
  }
  return { take, changes };
}

/**
 * What merging `fromId` into `intoId` would do, for a person to read before it
 * is done. Throws when the two can't be one club.
 *
 * @returns {string[]} one line for each fact and address
 */
export function mergePreview(db, fromId, intoId) {
  const [from, into] = [getClub(db, fromId), getClub(db, intoId)];
  if (!from || !into) throw new Error('One of the two rows is gone. Look again.');
  if (fromId === intoId) throw new Error('That is one row already.');
  if (from.club_number && into.club_number) throw new Error(`#${from.club_number} and #${into.club_number} are two clubs: a club has one number.`);
  // Which addresses may be written to goes by country, so one can't just give way to the other.
  if (from.country && into.country && from.country !== into.country) {
    throw new Error(`${from.name} is in ${from.country} and ${into.name} in ${into.country}, so they are two clubs. If one of those is wrong, correct it first with "set".`);
  }
  const campaign = db.prepare('SELECT campaign_id FROM messages WHERE club_id = ? AND campaign_id IS NOT NULL UNION SELECT id FROM campaigns WHERE reference_club_id = ?').get(fromId, fromId);
  if (campaign) throw new Error(`${from.name} is part of campaign ${campaign.campaign_id}. Merge the other row into it instead.`);

  const kept = new Map(listContacts(db, intoId).map((contact) => [contact.address, contact]));
  const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE club_id = ?`).get(fromId).n;
  const isStopped = Boolean(from.do_not_contact_on || into.do_not_contact_on);
  return [
    `name: keeps ${into.name}, and remembers ${from.name}`,
    ...mergedFacts(from, into).changes.map(({ fact, value, taken, dropped }) => `${fact}: ${taken ? 'takes' : 'keeps'} ${value}${dropped === null ? '' : `, drops ${dropped}`}`),
    ...listContacts(db, fromId).map((contact) => {
      const twin = kept.get(contact.address);
      const lost = twin ? mergedContact(contact, twin).lost.map(({ note }) => note) : ['moves over'];
      return `contact ${contact.address}: ${lost.join('; ') || 'both rows have it'}`;
    }),
    ...[['evidence', 'evidence'], ['messages', 'messages and visits'], ['outcomes', 'answers']].flatMap(([table, words]) => (count(table) ? [`${words}: ${count(table)} move over`] : [])),
    ...(isStopped ? ['do-not-write list: gets every address of both rows, because one of them asked to be left alone'] : []),
  ];
}

/**
 * Two rows turned out to be one club: everything known about `fromId` goes to
 * `intoId`, whose own facts win, and the row `fromId` is deleted. What it was
 * called stays in merged_clubs, and what the kept row did not take is written
 * down as evidence.
 *
 * @param {{shown?: string[]}} options - shown: the mergePreview a person said yes to
 */
export function mergeClubs(db, fromId, intoId, now = new Date(), { shown = null } = {}) {
  inTransaction(db, () => {
    const preview = mergePreview(db, fromId, intoId);
    if (shown && shown.join('\n') !== preview.join('\n')) throw new Error('Not merged. One of the two rows changed after it was shown. Look again.');
    const [from, into] = [getClub(db, fromId), getClub(db, intoId)];
    const { take, changes } = mergedFacts(from, into);
    // A contact or evidence both rows hold would collide: fold the old one into the kept one first.
    mergeSharedContacts(db, fromId, intoId, now);
    mergeSharedEvidence(db, fromId, intoId);
    for (const table of ['contacts', 'evidence', 'messages', 'outcomes', 'club_edits']) db.prepare(`UPDATE OR IGNORE ${table} SET club_id = ? WHERE club_id = ?`).run(intoId, fromId);
    db.prepare('UPDATE evidence SET related_club_id = ? WHERE related_club_id = ?').run(intoId, fromId);
    // A link between the two rows links nothing now.
    db.prepare('UPDATE evidence SET related_club_id = NULL WHERE club_id = related_club_id').run();
    // Rows that were merged into this one go along with it.
    db.prepare('UPDATE merged_clubs SET club_id = ? WHERE club_id = ?').run(intoId, fromId);
    rememberMerged(db, intoId, { ...from, old_id: fromId }, now);
    db.prepare('DELETE FROM clubs WHERE id = ?').run(fromId);
    updateClub(db, intoId, take, { now });
    const dropped = changes.filter((change) => change.dropped !== null).map((change) => `${change.fact} ${change.dropped}`);
    if (dropped.length) addEvidence(db, intoId, { kind: 'other', note: `Merged with "${from.name}" (row ${fromId}). No longer on the row: ${dropped.join('; ')}.`, observedOn: now.toISOString() });
    // A stop on either row covers the whole club, so every address of both rows.
    const stopped = [into, from].find((club) => club.do_not_contact_on);
    if (stopped) {
      doNotContact(db, intoId, stopped.do_not_contact_reason, new Date(stopped.do_not_contact_on));
      stopClub(db, intoId, { reason: stopped.do_not_contact_reason, note: `the club is left alone since ${stopped.do_not_contact_on}` }, now);
    }
  });
}

function rememberMerged(db, clubId, row, now) {
  const names = ['old_id', 'name', 'club_number', 'city', 'region', 'country', 'lat', 'lon', 'district', 'website'];
  db.prepare(`INSERT INTO merged_clubs (club_id, name_key, merged_at, ${names.join(', ')}) VALUES (?, ?, ?, ${names.map(() => '?').join(', ')})`).run(
    clubId, nameKey(row.name), now.toISOString(), ...names.map((name) => row[name] ?? null)
  );
}

/**
 * A merge from before merged_clubs, as a person remembers it: checked, and not
 * written yet. Nothing on the kept row changes by it.
 *
 * @param {{oldId: number, name: string, number?: string, website?: string}} old - the row that is gone
 * @returns {{row: Object, lines: string[]}} lines: what recordEarlierMerge will write, for a person to read
 */
export function earlierMerge(db, clubId, { oldId, name, number = null, website = null }) {
  const club = getClub(db, clubId);
  const fields = clubFields({ name, club_number: number, website });
  if (fields.website && !hostOf(fields.website)) throw new Error('A website is a whole address, like https://club.example.');
  const holder = getClub(db, oldId);
  if (holder && (holder.id === clubId || holder.name_key === nameKey(fields.name))) throw new Error(`Row ${oldId} is still here: it is ${holder.name}. To put two rows together, use "merge".`);
  const known = mergedAway(db, oldId);
  if (known) throw new Error(`Row ${oldId} is on record already: ${known.row.name}, merged into ${known.club.name} (id ${known.club.id}).`);
  if (listMerged(db, clubId).some((row) => row.name_key === nameKey(fields.name) && (holder || row.old_id === null))) throw new Error(`${fields.name} is on record already as merged into ${club.name}.`);
  if (fields.club_number) {
    if (club.club_number && club.club_number !== fields.club_number) throw new Error(`${club.name} is #${club.club_number}, and #${fields.club_number} is another club: a club has one number.`);
    const owner = db.prepare('SELECT id, name FROM clubs WHERE club_number = ? AND id <> ?').get(fields.club_number, clubId);
    if (owner) throw new Error(`#${fields.club_number} is ${owner.name} (id ${owner.id}).`);
  }
  return {
    row: { ...fields, old_id: holder ? null : oldId },
    lines: [
      `kept row: ${club.name} (id ${clubId}), which stays as it is`,
      `name: ${fields.name}`,
      `club number: ${fields.club_number ? `#${fields.club_number}` : 'none given'}`,
      `website: ${fields.website ?? 'none given'}`,
      holder ? `row ${oldId}: not recorded, because that id is ${holder.name} now` : `row ${oldId}: no other club will get that id`,
    ],
  };
}

/** Write down a merge from before merged_clubs, so that lists and searches know the club by its old name too. */
export function recordEarlierMerge(db, clubId, old, now = new Date(), { shown = null } = {}) {
  inTransaction(db, () => {
    const { row, lines } = earlierMerge(db, clubId, old);
    if (shown && shown.join('\n') !== lines.join('\n')) throw new Error('Not recorded. The ledger changed after this was shown. Look again.');
    rememberMerged(db, clubId, row, now);
    addEvidence(db, clubId, { kind: 'other', note: `"${row.name}" (row ${old.oldId}) was merged into this one earlier; written down by hand.`, observedOn: now.toISOString() });
  });
}

/** Ask-to-stop, for the whole club. The first reason stays. */
export function doNotContact(db, clubId, reason, now = new Date()) {
  db.prepare('UPDATE clubs SET do_not_contact_on = ?, do_not_contact_reason = ?, updated_at = ? WHERE id = ? AND do_not_contact_on IS NULL').run(
    now.toISOString().slice(0, 10), reason, now.toISOString(), clubId
  );
}

export function addEvidence(db, clubId, { kind, note = '', sourceUrl = null, relatedClubId = null, observedOn }) {
  const on = isoDate(observedOn);
  if (!on) throw new Error('Evidence needs the date it was seen, like 2026-12-22.');
  db.prepare(
    'INSERT INTO evidence (club_id, kind, note, source_url, related_club_id, observed_on) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (club_id, kind, observed_on, note) DO NOTHING'
  ).run(clubId, kind, note, sourceUrl, relatedClubId, on);
}

/** A list read again next week says nothing new, so its evidence keeps the date it was first seen. */
export function addEvidenceOnce(db, clubId, item) {
  if (listEvidence(db, clubId).some((held) => held.kind === item.kind && held.note === item.note)) return;
  addEvidence(db, clubId, item);
}

export const listEvidence = (db, clubId) => db.prepare('SELECT * FROM evidence WHERE club_id = ? ORDER BY observed_on DESC, id DESC').all(clubId);

/**
 * Add a way to reach a club. It starts with no basis: having an address is not
 * being allowed to use it (setBasis).
 */
export function addContact(db, clubId, { kind, address, name = null, role = null, source, verifiedOn = null }, now = new Date()) {
  const given = String(address ?? '').trim();
  const clean = kind === 'form' ? given : normalizeEmail(given);
  if (kind === 'form' ? !hostOf(given) : !isEmailish(given)) throw new Error(`Not ${kind === 'form' ? 'a web address' : 'an email address'}: ${given}`);
  if (!String(source ?? '').trim()) throw new Error('A contact needs its source: the page it is published on, or how we were given it.');
  if (verifiedOn !== null && !isoDate(verifiedOn)) throw new Error('verifiedOn must be a date like 2026-12-22.');
  const existing = db.prepare('SELECT id FROM contacts WHERE club_id = ? AND address = ?').get(clubId, clean);
  if (existing) return { id: existing.id, created: false };
  const { lastInsertRowid } = db
    .prepare('INSERT INTO contacts (club_id, kind, address, name, role, source, verified_on, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(clubId, kind, clean, name, role, source.trim(), verifiedOn, now.toISOString());
  return { id: Number(lastInsertRowid), created: true };
}

/** What was sent, said and done with a club, oldest first. */
export const clubHistory = (db, clubId) =>
  db
    .prepare(
      `SELECT sent_at AS at, channel || CASE WHEN campaign_id IS NULL THEN '' ELSE ' (' || campaign_id || ', step ' || step || ')' END || coalesce(': ' || coalesce(note, subject), '') AS what FROM messages WHERE club_id = ? AND status = 'sent'
       UNION ALL SELECT at, kind || coalesce(': ' || note, '') FROM outcomes WHERE club_id = ?
       UNION ALL SELECT at, 'changed on the ' || source || ': ' || CASE field WHEN 'usage' THEN 'timer use' ELSE 'last looked at' END || ' ' || coalesce(old_value, '(empty)') || ' -> ' || coalesce(new_value, '(empty)') FROM club_edits WHERE club_id = ? ORDER BY 1`
    )
    .all(clubId, clubId, clubId);

export const listContacts = (db, clubId) => db.prepare('SELECT * FROM contacts WHERE club_id = ? ORDER BY id').all(clubId);
export const getContact = (db, id) => db.prepare('SELECT * FROM contacts WHERE id = ?').get(id) ?? null;

/**
 * Record why we may write to a contact, with the evidence and its date. The page
 * also shows whose address it is, so `kind` corrects what a list guessed.
 */
export function setBasis(db, contactId, { basis, note, on, source, kind }) {
  const contact = getContact(db, contactId);
  if (!contact) throw new Error(`No contact ${contactId}.`);
  const date = isoDate(on);
  if (!String(note ?? '').trim() || !date) throw new Error('A basis needs its evidence (what shows it) and the date.');
  if (basis === 'published' && !hostOf(source ?? contact.source)) {
    throw new Error('A published address needs the web page it is published on as its source.');
  }
  db.prepare('UPDATE contacts SET basis = ?, basis_note = ?, basis_on = ?, source = ?, verified_on = ?, kind = ? WHERE id = ?').run(
    basis, note.trim(), date, source ?? contact.source, basis === 'published' ? date : contact.verified_on, kind ?? contact.kind, contactId
  );
}

/**
 * Never write to this address again. If a club asked, or marked a message as
 * spam, the whole club is left alone, not only the inbox that answered.
 *
 * @returns {{added: boolean, clubs: number[]}}
 */
export function suppress(db, address, { reason, note = null }, now = new Date()) {
  const clean = normalizeEmail(address);
  if (!isEmailish(clean)) throw new Error(`Not an email address: ${address}`);
  // Someone whose mail bounced can still ask us to stop; a stop never turns back into a bounce.
  const { changes } = db
    .prepare(
      `INSERT INTO suppressions (address, reason, note, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (address) DO UPDATE SET reason = excluded.reason, note = excluded.note WHERE suppressions.reason = 'bounced' AND excluded.reason <> 'bounced'`
    )
    .run(clean, reason, note, now.toISOString());
  const clubs = db.prepare('SELECT DISTINCT club_id FROM contacts WHERE address = ?').all(clean).map((row) => row.club_id);
  if (reason !== 'bounced') for (const id of clubs) doNotContact(db, id, reason, now);
  return { added: changes > 0, clubs };
}

/**
 * Leave a club alone for good: the club, every address we hold for it, and
 * every other club that shares one of them.
 */
export function stopClub(db, clubId, { reason, suppressAs = 'asked', note = null }, now = new Date()) {
  doNotContact(db, clubId, reason, now);
  for (const { id } of clubsSharingAddress(db, clubId)) doNotContact(db, id, reason, now);
  for (const { kind, address } of listContacts(db, clubId)) {
    if (kind !== 'form') suppress(db, address, { reason: suppressAs, note }, now);
  }
}

/** The other clubs in the ledger that can be reached at one of this club's addresses. */
export function clubsSharingAddress(db, clubId) {
  return db
    .prepare('SELECT DISTINCT c.id, c.name, c.do_not_contact_on FROM contacts mine JOIN contacts theirs ON theirs.address = mine.address JOIN clubs c ON c.id = theirs.club_id WHERE mine.club_id = ? AND c.id <> ?')
    .all(clubId, clubId);
}

/**
 * Sorts messages and answers by when they happened. What is written down by hand
 * has only its day and stands at noon, so within one day the order in which they
 * were recorded decides. Nothing happened after it was recorded.
 */
function inOrder({ at, recorded_at: recordedAt }) {
  return `${localDay(new Date(at < recordedAt ? at : recordedAt))} ${recordedAt}`;
}

/**
 * The last message to the people behind this club, by anything but
 * `exceptCampaign`: to the club, or to another club with the same address. A
 * visit is not a message.
 *
 * @returns {{at: string, answered: boolean}|null} answered: whether any of those
 *   clubs has answered since (ANSWERS); what it said before that message doesn't count
 */
export function lastWrittenTo(db, clubId, { exceptCampaign = null } = {}) {
  const ids = [clubId, ...clubsSharingAddress(db, clubId).map((club) => club.id)];
  const slots = (values) => values.map(() => '?').join(', ');
  const messages = db
    .prepare(
      `SELECT sent_at AS at, CASE WHEN campaign_id IS NULL THEN created_at ELSE sent_at END AS recorded_at FROM messages WHERE club_id IN (${slots(ids)})
       AND status = 'sent' AND channel IN ('email', 'form') AND (? IS NULL OR campaign_id IS NOT ?)`
    )
    .all(...ids, exceptCampaign, exceptCampaign);
  if (!messages.length) return null;
  const answers = db.prepare(`SELECT at, coalesce(recorded_at, at) AS recorded_at FROM outcomes WHERE club_id IN (${slots(ids)}) AND kind IN (${slots(ANSWERS)})`).all(...ids, ...ANSWERS);
  const latest = (values) => values.sort().at(-1) ?? '';
  return { at: latest(messages.map(({ at }) => at)), answered: latest(answers.map(inOrder)) > latest(messages.map(inOrder)) };
}

/** The do-not-write list: address to reason. */
export const suppressedAddresses = (db) => new Map(db.prepare('SELECT address, reason FROM suppressions').all().map((row) => [row.address, row.reason]));

export function getSetting(db, name) {
  return db.prepare('SELECT value FROM settings WHERE name = ?').get(name)?.value ?? null;
}

export function setSetting(db, name, value) {
  db.prepare('INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value').run(name, value);
}

/**
 * What the announcement email's own records say about the addresses we hold:
 * someone who unsubscribed there is suppressed here, and a club whose address
 * is a stored app contact is one where someone added the app. Only addresses already in
 * the ledger are looked at; nothing is copied out of the app's records.
 *
 * @param {{contacts: Array<{uid: string, record: any}>, optOuts: Set<string>}} audience - loadAudience
 */
export function applyAppRecords(db, { contacts, optOuts }, now = new Date()) {
  const optedOut = new Set();
  const users = new Set();
  for (const { uid, record } of contacts) {
    if (!isEmailish(record?.email)) continue;
    const address = normalizeEmail(record.email);
    users.add(address);
    if (optOuts.has(uid)) optedOut.add(address);
  }
  const result = { suppressed: 0, users: 0 };
  inTransaction(db, () => {
    for (const { club_id: clubId, address } of db.prepare('SELECT club_id, address FROM contacts').all()) {
      if (optedOut.has(address) && suppress(db, address, { reason: 'opted_out', note: 'unsubscribed from the announcement email' }, now).added) {
        result.suppressed += 1;
      }
      if (!users.has(address)) continue;
      const club = getClub(db, clubId);
      if (club.usage !== 'unknown') continue;
      updateClub(db, clubId, { usage: 'signed_up' }, { now });
      addEvidence(db, clubId, { kind: 'product_record', note: 'the address we hold is a stored app contact', observedOn: now.toISOString() });
      result.users += 1;
    }
  });
  return result;
}
