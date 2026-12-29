/**
 * A list of clubs from a CSV file into the ledger. Reads the headers of the
 * lists we already have: the 2026 outreach lists and the club registry (#295).
 *
 * An imported address is kept but never cleared for writing: a list says an
 * address exists, not where it is published or whether the club minds.
 */

import { inTransaction } from './db.mjs';
import { addContact, addEvidence, getClub, listEvidence, upsertClub } from './ledger.mjs';
import { clubNumber, clubType, divisionAndArea, isoDate, languageCodes, meetingFormat, withoutPhoneNumbers } from './normalize.mjs';
import { knowsTheTimer, usesTheTimer } from './rules.mjs';

const pick = (row, ...names) => names.map((name) => row[name]).find((value) => value !== undefined && value !== '') ?? '';

// The registry's own words for how sure we are that a club uses the timer.
const USAGE = {
  active: 'active', confirmed_active: 'active', active_user: 'active',
  known: 'known', known_user: 'known', '1-existing-user': 'known',
  lapsed: 'lapsed', historical: 'lapsed',
  signed_up: 'signed_up',
};
// Shown on the globe because the owner decided so: the club itself was not asked.
const DISPLAY = { approved: 'approved', not_asked: 'not_asked', owner_decision: 'not_asked', declined: 'declined' };

/** One CSV row as ledger fields. */
export function readRow(row) {
  const given = pick(row, 'format');
  const area = pick(row, 'area');
  const parsedArea = divisionAndArea(area);
  const languages = languageCodes(pick(row, 'language', 'languages'));
  const notes = [pick(row, 'notes', 'source_notes'), pick(row, 'contact_notes')].map(withoutPhoneNumbers).filter(Boolean).join(' | ');
  const display = pick(row, 'display_status', 'display_permission', 'public_display');
  const number = clubNumber(pick(row, 'club_number', 'number'));
  // A guess at which club someone meant. What that person did is then no fact about this club.
  const unsure = pick(row, 'status') === 'unverified';
  const ifSure = (value) => (unsure ? '' : value);
  return {
    club: {
      name: pick(row, 'club_name', 'name'),
      club_number: number,
      city: pick(row, 'city'),
      region: pick(row, 'region', 'state'),
      country: pick(row, 'country'),
      lat: pick(row, 'lat', 'latitude'),
      lon: pick(row, 'lon', 'lng', 'longitude'),
      district: pick(row, 'district').replace(/^D(istrict)?\s*/i, ''),
      division: pick(row, 'division').replace(/^Div(ision)?\s+/i, '') || parsedArea.division,
      area: parsedArea.area,
      meeting: pick(row, 'meeting'),
      format: meetingFormat(given),
      // In Quebec's lists "Bilingual" is French and English.
      languages: languages || (/bilingual/i.test(pick(row, 'language')) && pick(row, 'country') === 'Canada' ? 'en,fr' : ''),
      club_type: clubType(`${pick(row, 'club_type')} ${given}`),
      website: pick(row, 'website'),
      verified_on: ifSure(isoDate(pick(row, 'verified_on'))),
      usage: USAGE[pick(row, 'usage', 'segment')] ?? USAGE[pick(row, 'status', 'activity_status')] ?? 'unknown',
      first_used_on: ifSure(isoDate(pick(row, 'first_used_on', 'first_seen'))),
      last_active_on: ifSure(isoDate(pick(row, 'last_active_on', 'last_activity'))),
      display_status: DISPLAY[display] ?? 'unknown',
      notes,
    },
    address: pick(row, 'contact_email', 'email'),
    // Officers' own addresses sit in club lists; the notes say which are.
    personal: /\bpersonal\b|\bVP[A-Z]*\b|\bpres(\.|ident)|\bofficer\b|\bsecretary\b/i.test(pick(row, 'contact_notes')),
    likelyUser: /^2-likely-user/.test(pick(row, 'segment')),
    unsure,
    surveyOn: ifSure(isoDate((`${pick(row, 'notes', 'source_notes')} ${pick(row, 'evidence')}`.match(/survey (\d{4}-\d{2}-\d{2})/) ?? [])[1])),
    evidence: withoutPhoneNumbers(pick(row, 'evidence')),
    skip: pick(row, 'status') === 'test_excluded',
  };
}

/** A list read again next week says nothing new, so its evidence keeps the date it was first seen. */
function addEvidenceOnce(db, clubId, item) {
  if (listEvidence(db, clubId).some((held) => held.kind === item.kind && held.note === item.note)) return;
  addEvidence(db, clubId, item);
}

/**
 * @param {Object[]} rows - from parseCsv
 * @param {{source: string, observedOn: string, overwrite?: boolean, evidence?: string}} options
 *   evidence: what kind of evidence the whole list is, when it is one kind
 */
export function importClubs(db, rows, { source, observedOn, overwrite = false, evidence, now = new Date() }) {
  const result = { created: 0, updated: 0, unchanged: 0, contacts: 0, skipped: 0, problems: [] };
  inTransaction(db, () => {
    rows.forEach((row, index) => {
      const read = readRow(row);
      if (read.skip) {
        result.skipped += 1;
        return;
      }
      try {
        const { id, created, changed, kept } = upsertClub(db, read.club, { overwrite, now });
        result[created ? 'created' : changed.length ? 'updated' : 'unchanged'] += 1;
        if (read.unsure && knowsTheTimer(getClub(db, id))) {
          result.problems.push(`row ${index + 2}, ${read.club.name}: the list is no longer sure this is the club, and the ledger still says it ${usesTheTimer(getClub(db, id)) ? 'uses' : 'added'} the timer. If nothing else shows that, run: set ${id} usage=unknown`);
        }
        if (kept.length) result.problems.push(`row ${index + 2}, ${read.club.name}: kept what the ledger had for ${kept.join(', ')}`);
        if (read.surveyOn) addEvidence(db, id, { kind: 'survey', note: 'named their club in the in-app survey', observedOn: read.surveyOn });
        if (read.likelyUser) {
          addEvidenceOnce(db, id, { kind: 'usage', note: 'anonymous use in this area; no proof that this club uses the timer', observedOn });
        }
        addEvidenceOnce(db, id, { kind: evidence ?? 'other', note: `listed in ${source}${read.unsure ? ', not sure it is this club' : ''}${read.evidence ? `: ${read.evidence}` : ''}`, observedOn });
        if (read.address) {
          const added = addContact(db, id, { kind: read.personal ? 'personal' : 'club_inbox', address: read.address, source: `imported from ${source}; where it is published was not recorded` }, now);
          if (added.created) result.contacts += 1;
        }
      } catch (error) {
        result.problems.push(`row ${index + 2}, ${read.club.name || 'no name'}: ${error.message}`);
      }
    });
  });
  return result;
}
