/**
 * Reading and writing the outreach ledger. Every write that states a fact
 * about a club or a contact goes through here, so the checks sit in one place.
 */

import { isEmailish, normalizeEmail } from '../../../worker/email.js';
import { inTransaction } from './db.mjs';
import { clubNumber, countryCode, divisionAndArea, foldText, hostOf, isoDate, languageCodes, nameKey } from './normalize.mjs';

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
 * The one club a person means: "12" is a ledger id, "#900015" a club number,
 * anything else a name. Throws when it is none or several, so a command never
 * acts on the wrong club.
 */
export function findClub(db, query) {
  const given = String(query ?? '').trim();
  let rows;
  if (/^#\d+$/.test(given)) rows = db.prepare('SELECT id FROM clubs WHERE club_number = ?').all(clubNumber(given));
  else if (/^\d+$/.test(given)) rows = db.prepare('SELECT id FROM clubs WHERE id = ?').all(Number(given));
  else {
    rows = db.prepare('SELECT id FROM clubs WHERE name_key = ?').all(nameKey(given));
    if (!rows.length && given) {
      // Whole words only: "art" must not find Smart Speakers.
      rows = db.prepare("SELECT id FROM clubs WHERE instr(' ' || name_key || ' ', ' ' || ? || ' ') > 0").all(nameKey(given));
    }
  }
  if (rows.length === 1) return getClub(db, rows[0].id);
  if (!rows.length) throw new Error(`No club matches "${given}". Use its ledger id, #club-number or name; "clubs" lists them, and "import" adds clubs from a CSV file.`);
  const names = rows.slice(0, 8).map((row) => `${row.id} ${getClub(db, row.id).name}`);
  throw new Error(`"${given}" matches ${rows.length} clubs: ${names.join('; ')}. Use the ledger id.`);
}

/** Whether one text holds all of the other, word for word: "Montreal QC" and "Montreal". */
function overlap(a, b) {
  const [x, y] = [` ${foldText(a)} `, ` ${foldText(b)} `];
  return x.includes(y) || y.includes(x);
}

/**
 * The club already in the ledger that this row describes, or null. Throws when
 * it might be another club: its address filed under the wrong one would send a
 * message, or a stop, to the wrong people.
 */
function matchClub(db, fields) {
  if (fields.club_number) {
    const byNumber = db.prepare('SELECT * FROM clubs WHERE club_number = ?').get(fields.club_number);
    if (byNumber && !overlap(byNumber.name_key, nameKey(fields.name))) {
      throw new Error(`#${fields.club_number} is ${byNumber.name} (id ${byNumber.id}) in the ledger. If the club was renamed, run: set ${byNumber.id} name="${fields.name}"`);
    }
    if (byNumber) return byNumber;
  }
  const sameName = db.prepare('SELECT * FROM clubs WHERE name_key = ?').all(nameKey(fields.name));
  // Two clubs can share a name. Same name is the same club only when nothing
  // both rows state says otherwise.
  const agrees = (club) =>
    ['club_number', 'country', 'district'].every((name) => isBlank(club[name]) || isBlank(fields[name]) || club[name] === fields[name]);
  const matches = sameName.filter(agrees);
  if (matches.length > 1) throw new Error(`"${fields.name}" matches ${matches.length} clubs in the ledger; give its club number.`);
  const [match] = matches;
  const sameNumber = match?.club_number && match.club_number === fields.club_number;
  if (match?.city && fields.city && !sameNumber && !overlap(match.city, fields.city)) {
    throw new Error(`there is already a ${match.name} in ${match.city} (id ${match.id}), and this one is in ${fields.city}. If they are two clubs, give both their club numbers.`);
  }
  return match ?? null;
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
  const existing = into === undefined ? matchClub(db, fields) : into && getClub(db, into);
  if (!existing) {
    const row = { ...fields, name_key: nameKey(fields.name), created_at: at, updated_at: at };
    const names = Object.keys(row);
    const { lastInsertRowid } = db
      .prepare(`INSERT INTO clubs (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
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

/**
 * An address both rows hold: the kept contact's known facts win and its blanks
 * come from the old one. The basis, its note and its date move as one group.
 * A different known basis on the old row is written down as evidence, never
 * swapped in. Messages that went to the old contact now point at the kept one.
 */
function mergeSharedContacts(db, fromId, intoId) {
  const pairs = db
    .prepare('SELECT old.id AS old_id, kept.id AS kept_id FROM contacts old JOIN contacts kept ON kept.address = old.address AND kept.club_id = ? WHERE old.club_id = ?')
    .all(intoId, fromId);
  for (const pair of pairs) {
    const [old, kept] = [getContact(db, pair.old_id), getContact(db, pair.kept_id)];
    const fill = {};
    for (const name of ['name', 'role', 'verified_on']) if (isBlank(kept[name]) && !isBlank(old[name])) fill[name] = old[name];
    if (kept.basis === 'unknown' && old.basis !== 'unknown') {
      Object.assign(fill, { basis: old.basis, basis_note: old.basis_note, basis_on: old.basis_on });
      // A published address needs the page it is published on.
      if (old.basis === 'published' && !hostOf(kept.source) && hostOf(old.source)) fill.source = old.source;
    } else if (old.basis !== 'unknown' && (old.basis !== kept.basis || old.basis_note !== kept.basis_note || old.basis_on !== kept.basis_on)) {
      addEvidence(db, intoId, {
        kind: 'other',
        note: `Merged contact ${old.address}: the other row recorded basis ${old.basis} (${old.basis_note}), source ${old.source}; this row keeps ${kept.basis}.`,
        observedOn: old.basis_on,
      });
    }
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

/**
 * Two rows turned out to be one club: everything known about `fromId` goes to
 * `intoId`, whose own facts win, and the row `fromId` is deleted.
 */
export function mergeClubs(db, fromId, intoId, now = new Date()) {
  const [from, into] = [getClub(db, fromId), getClub(db, intoId)];
  if (fromId === intoId) throw new Error('That is one row already.');
  if (from.club_number && into.club_number) throw new Error(`#${from.club_number} and #${into.club_number} are two clubs: a club has one number.`);
  const campaign = db.prepare('SELECT campaign_id FROM messages WHERE club_id = ? AND campaign_id IS NOT NULL UNION SELECT id FROM campaigns WHERE reference_club_id = ?').get(fromId, fromId);
  if (campaign) throw new Error(`${from.name} is part of campaign ${campaign.campaign_id}. Merge the other row into it instead.`);
  inTransaction(db, () => {
    // A contact or evidence both rows hold would collide: fold the old one into the kept one first.
    mergeSharedContacts(db, fromId, intoId);
    mergeSharedEvidence(db, fromId, intoId);
    for (const table of ['contacts', 'evidence', 'messages', 'outcomes', 'club_edits']) db.prepare(`UPDATE OR IGNORE ${table} SET club_id = ? WHERE club_id = ?`).run(intoId, fromId);
    db.prepare('UPDATE evidence SET related_club_id = ? WHERE related_club_id = ?').run(intoId, fromId);
    // A link between the two rows links nothing now.
    db.prepare('UPDATE evidence SET related_club_id = NULL WHERE club_id = related_club_id').run();
    db.prepare('DELETE FROM clubs WHERE id = ?').run(fromId);
    updateClub(db, intoId, Object.fromEntries(CLUB_FIELDS.filter((name) => isBlank(into[name]) && !isBlank(from[name])).map((name) => [name, from[name]])), { now });
    if (from.do_not_contact_on) doNotContact(db, intoId, from.do_not_contact_reason, new Date(from.do_not_contact_on));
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
 * When the people behind this club were last written to, by anything but
 * `exceptCampaign`: the club, or another club with the same address. A visit
 * is not a message.
 */
export function lastWrittenTo(db, clubId, { exceptCampaign = null } = {}) {
  const ids = [clubId, ...clubsSharingAddress(db, clubId).map((club) => club.id)];
  return db
    .prepare(
      `SELECT MAX(sent_at) AS at FROM messages WHERE club_id IN (${ids.map(() => '?').join(', ')})
       AND status = 'sent' AND channel IN ('email', 'form') AND (? IS NULL OR campaign_id IS NOT ?)`
    )
    .get(...ids, exceptCampaign, exceptCampaign).at;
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
