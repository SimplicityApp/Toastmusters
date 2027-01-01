import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { approveDrafts, coldPause, createCampaign, draftsToReview, dueMessages, logTouch, pickClub, purgeOldContacts, recordOutcome } from './campaigns.mjs';
import { DatabaseSync } from 'node:sqlite';
import { backupLedger, ledgerPath, migrate, openLedger, plainly } from './db.mjs';
import {
  addContact, addEvidence, applyAppRecords, clubHistory, changeClubFromPage, earlierMerge, findClub, getClub, getContact, lastWrittenTo, listClubs, listContacts, listEvidence,
  listMerged, mergeClubs, mergePreview, mergedAway, recordEarlierMerge, setBasis, stopClub, suppress, suppressedAddresses, updateClub, upsertClub,
} from './ledger.mjs';
import { contactProblems } from './rules.mjs';
import { HOOK, NOW, STEPS, coldClub, dateOf, daysAgo, referenceClub, testLedger } from './test-ledger.mjs';

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'outreach', 'migrations');
const dirs = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-test-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe('the ledger file', () => {
  it('lives in the user\'s own application data, or where OUTREACH_DB says', () => {
    expect(ledgerPath({}, { platform: 'darwin', home: '/Users/x' })).toBe('/Users/x/Library/Application Support/Toastmusters/outreach.db');
    expect(ledgerPath({}, { platform: 'linux', home: '/home/x' })).toBe('/home/x/.local/share/toastmusters/outreach.db');
    expect(ledgerPath({ OUTREACH_DB: '/data/l.db' })).toBe('/data/l.db');
  });

  it('refuses to be created inside a git checkout: the repository is public', () => {
    const dir = tempDir();
    mkdirSync(join(dir, '.git'));
    expect(() => openLedger(join(dir, 'deep', 'outreach.db'))).toThrow('cannot live inside a git checkout');
    // Nor through a link that leads into one.
    const link = join(tempDir(), 'elsewhere');
    symlinkSync(dir, link);
    expect(() => openLedger(join(link, 'deep', 'outreach.db'))).toThrow('cannot live inside a git checkout');
  });

  it('is readable by its owner only, opens again with its data, and backs up whole', () => {
    const path = join(tempDir(), 'private', 'outreach.db');
    const db = openLedger(path);
    upsertClub(db, { name: 'Harbour Lights' });
    db.close();
    expect(statSync(path).mode & 0o777).toBe(0o600);

    const again = openLedger(path);
    const copy = backupLedger(again, path, NOW);
    again.close();
    expect(statSync(copy).mode & 0o777).toBe(0o600);
    const restored = openLedger(copy);
    expect(findClub(restored, 'Harbour Lights').name).toBe('Harbour Lights');
    restored.close();
  });
});

describe('clubs', () => {
  it('finds the same club by number, or by name when nothing says otherwise', () => {
    const db = testLedger();
    const { id } = upsertClub(db, { name: 'Novel O.R.A.T.E. Toastmasters Club', club_number: '09000613', country: 'USA' });
    expect(upsertClub(db, { name: 'Novel ORATE Club of Springfield', club_number: '9000613' })).toMatchObject({ id, created: false });
    expect(upsertClub(db, { name: 'Novel ORATE Toastmasters' })).toMatchObject({ id, created: false });
    // The same name in another country is another club.
    expect(upsertClub(db, { name: 'Novel ORATE', country: 'Ghana' }).created).toBe(true);
  });

  it('stops rather than file one club under another', () => {
    const db = testLedger();
    upsertClub(db, { name: 'Harbour Lights', club_number: '123', city: 'Ottawa ON', country: 'CA' });
    expect(() => upsertClub(db, { name: 'River Speakers', club_number: '123' })).toThrow('#123 is Harbour Lights (id 1)');
    expect(() => upsertClub(db, { name: 'Harbour Lights', city: 'Vancouver', country: 'CA' })).toThrow('already a Harbour Lights in Ottawa ON');
    expect(upsertClub(db, { name: 'Harbour Lights', city: 'Ottawa', country: 'CA' }).id).toBe(1);
    expect(upsertClub(db, { name: 'Harbour Lights', city: 'Vancouver', country: 'CA', club_number: '456' }).created).toBe(true);
  });

  it('fills blanks and keeps what it had, unless told to overwrite', () => {
    const db = testLedger();
    const { id } = upsertClub(db, { name: 'Harbour Lights', city: 'Montreal', meeting: 'Tue' });
    expect(upsertClub(db, { name: 'Harbour Lights', meeting: 'Wed', district: 'D61', format: 'online' })).toMatchObject({ changed: ['district', 'format'], kept: ['meeting'] });
    expect(getClub(db, id)).toMatchObject({ meeting: 'Tue', district: '61', format: 'online' });
    upsertClub(db, { name: 'Harbour Lights', meeting: 'Wed', district: '' }, { overwrite: true });
    expect(getClub(db, id)).toMatchObject({ city: 'Montreal', meeting: 'Wed', district: '61' });
  });

  it('trusts a caller that matched the row itself', () => {
    const db = testLedger();
    const { id } = upsertClub(db, { name: 'Harbour Lights', city: 'Ottawa', country: 'CA' });
    expect(upsertClub(db, { name: 'Harbor Lights TM', district: '61' }, { into: id })).toMatchObject({ id, created: false, changed: ['district'] });
    expect(getClub(db, id).name).toBe('Harbour Lights');
    expect(upsertClub(db, { name: 'Harbour Lights', city: 'Vancouver', country: 'CA' }, { into: null }).created).toBe(true);
  });

  it('says in plain words that a number is taken', () => {
    const db = testLedger();
    upsertClub(db, { name: 'Harbour Lights', club_number: '123' });
    const { id } = upsertClub(db, { name: 'River Speakers' });
    let message;
    try {
      updateClub(db, id, { club_number: '123' });
    } catch (error) {
      message = plainly(error.message);
    }
    expect(message).toBe('Another club in the ledger has that club number.');
  });

  it('keeps places at city level', () => {
    const db = testLedger();
    const { id } = upsertClub(db, { name: 'Harbour Lights', lat: '45.508888', lon: '-73.561668' });
    expect(getClub(db, id)).toMatchObject({ lat: 45.51, lon: -73.56 });
  });

  it('keeps what a person types in the same form as an import', () => {
    const db = testLedger();
    const { id } = upsertClub(db, { name: 'Harbour Lights' });
    updateClub(db, id, { languages: 'French, English', district: 'District 61', division: 'Division G', area: 'G05' });
    expect(getClub(db, id)).toMatchObject({ languages: 'en,fr', district: '61', division: 'G', area: '5' });
    expect(() => updateClub(db, id, { languages: 'Klingon' })).toThrow('Not a language I know');
    expect(() => updateClub(db, id, { name: null })).toThrow('needs a name');
  });

  it('never picks one of several clubs for you, or one by part of a word', () => {
    const db = testLedger();
    upsertClub(db, { name: 'Harbour Lights', country: 'CA' });
    upsertClub(db, { name: 'Harbour Lights', country: 'US' });
    expect(() => findClub(db, 'Harbour Lights')).toThrow('matches 2 clubs');
    expect(() => findClub(db, 'Nowhere')).toThrow('No club matches');
    const smart = upsertClub(db, { name: 'Smart Speakers of Hull' }).id;
    expect(() => findClub(db, 'art', { partOfName: true })).toThrow('No club matches');
    expect(findClub(db, 'smart speakers', { partOfName: true }).id).toBe(smart);
  });

  it('takes a part of a name only when it is told to', () => {
    const db = testLedger();
    const smart = upsertClub(db, { name: 'Smart Speakers of Hull', club_number: '900015' }).id;
    expect(() => findClub(db, 'smart speakers')).toThrow(`No club is called "smart speakers". That is a part of the name Smart Speakers of Hull (id ${smart}). If you mean that club, use its id or its whole name.`);
    for (const query of [String(smart), '#0900015', 'Smart Speakers of Hull', 'The smart speakers of HULL toastmasters club']) expect(findClub(db, query).id).toBe(smart);
    // Clubs with no number are not the ones a number too long to be one means.
    upsertClub(db, { name: 'Hill Speakers' });
    for (const query of ['#12345678901', '', '!', '999', '#900016']) expect(() => findClub(db, query, { partOfName: true })).toThrow('No club matches');
  });

  describe('looks for a whole name first, also one from before a merge', () => {
    const NAMES = ['River Speakers', 'Les Orateurs', 'Les Orateurs de Sherbrooke'];
    const ledger = () => {
      const db = testLedger();
      const [kept, twin, other] = NAMES.map((name) => upsertClub(db, { name, city: name.split(' de ')[1] ?? 'Laval' }, { now: NOW }).id);
      return { db, kept, twin, other };
    };
    const EITHER = [{}, { partOfName: true }];

    it('so a merged club\'s old name is never a part of another club\'s', () => {
      const { db, kept, twin, other } = ledger();
      expect(findClub(db, 'Les Orateurs').id).toBe(twin);
      mergeClubs(db, twin, kept, NOW);
      for (const options of EITHER) {
        for (const query of ['Les Orateurs', 'les orateurs toastmasters', String(twin)]) {
          expect(() => findClub(db, query, options)).toThrow(`Les Orateurs was merged into River Speakers. Use its ledger id, ${kept}.`);
        }
        expect(findClub(db, 'Les Orateurs de Sherbrooke', options).id).toBe(other);
        expect(findClub(db, String(other), options).id).toBe(other);
      }
    });

    it('through a chain of merges', () => {
      const { db, kept, twin, other } = ledger();
      const third = upsertClub(db, { name: 'Lake Speakers', city: 'Laval' }, { now: NOW }).id;
      const longer = upsertClub(db, { name: 'River Speakers of Gatineau', city: 'Gatineau' }, { now: NOW }).id;
      mergeClubs(db, twin, kept, NOW);
      mergeClubs(db, kept, third, NOW);
      for (const options of EITHER) {
        for (const [query, name] of [['Les Orateurs', 'Les Orateurs'], [String(twin), 'Les Orateurs'], ['River Speakers', 'River Speakers'], [String(kept), 'River Speakers']]) {
          expect(() => findClub(db, query, options)).toThrow(`${name} was merged into Lake Speakers. Use its ledger id, ${third}.`);
        }
      }
      for (const id of [third, other, longer]) expect(findClub(db, String(id)).id).toBe(id);
    });

    it('and picks none when one club has the name and another one had it', () => {
      const { db, kept, twin } = ledger();
      mergeClubs(db, twin, kept, NOW);
      const namesake = upsertClub(db, { name: 'Les Orateurs', city: 'Gatineau' }, { into: null, now: NOW }).id;
      for (const options of EITHER) {
        expect(() => findClub(db, 'Les Orateurs', options)).toThrow(`"Les Orateurs" matches 2 clubs: ${namesake} Les Orateurs in Gatineau; ${kept} River Speakers in Laval, once filed as Les Orateurs. Use the ledger id.`);
      }
      for (const id of [namesake, kept]) expect(findClub(db, String(id)).id).toBe(id);
    });

    it('and picks none when two clubs had it', () => {
      const { db, kept, twin, other } = ledger();
      mergeClubs(db, twin, kept, NOW);
      const namesake = upsertClub(db, { name: 'Les Orateurs', city: 'Sherbrooke' }, { into: null, now: NOW }).id;
      mergeClubs(db, namesake, other, NOW);
      expect(() => findClub(db, 'Les Orateurs')).toThrow(`matches 2 clubs: ${kept} River Speakers in Laval, once filed as Les Orateurs; ${other} Les Orateurs de Sherbrooke in Sherbrooke, once filed as Les Orateurs. Use the ledger id.`);
    });

    it('and finds the club when the other row had its name or number too', () => {
      const db = testLedger();
      const kept = upsertClub(db, { name: 'River Speakers' }, { now: NOW }).id;
      const twin = upsertClub(db, { name: 'River Speakers Toastmasters', club_number: '900015' }, { into: null, now: NOW }).id;
      expect(() => findClub(db, 'River Speakers')).toThrow('matches 2 clubs');
      mergeClubs(db, twin, kept, NOW);
      for (const query of ['River Speakers', '#900015']) expect(findClub(db, query).id).toBe(kept);
    });

    it('and does the same with a club number', () => {
      const { db, kept } = ledger();
      recordEarlierMerge(db, kept, { oldId: 70, name: 'Late Risers', number: '900015' }, NOW);
      expect(() => findClub(db, '#900015')).toThrow(`Late Risers was merged into River Speakers. Use its ledger id, ${kept}.`);
      const holder = upsertClub(db, { name: 'Hill Speakers', club_number: '900015' }, { into: null, now: NOW }).id;
      expect(() => findClub(db, '#900015')).toThrow(`"#900015" matches 2 clubs: ${holder} Hill Speakers; ${kept} River Speakers in Laval, once filed as Late Risers. Use the ledger id.`);
    });

    it('and counts former names when it looks for a part of one', () => {
      const { db, kept, twin, other } = ledger();
      mergeClubs(db, twin, kept, NOW);
      expect(() => findClub(db, 'orateurs', { partOfName: true })).toThrow(`"orateurs" matches 2 clubs: ${other} Les Orateurs de Sherbrooke in Sherbrooke; ${kept} River Speakers in Laval, once filed as Les Orateurs.`);
      expect(findClub(db, 'sherbrooke', { partOfName: true }).id).toBe(other);
    });
  });

  it('will not record a permission to be named without who gave it', () => {
    const db = testLedger();
    const { id } = upsertClub(db, { name: 'Harbour Lights', usage: 'active' });
    expect(() => updateClub(db, id, { reference_status: 'approved' })).toThrow();
    updateClub(db, id, { display_status: 'approved' });
    // Shown on the globe is not named to other clubs.
    expect(getClub(db, id)).toMatchObject({ display_status: 'approved', reference_status: 'unknown' });
  });

  it('clears a field back to blank, or to "unknown" where that is its blank', () => {
    const db = testLedger();
    const id = referenceClub(db);
    updateClub(db, id, { city: null, format: null });
    expect(getClub(db, id)).toMatchObject({ city: null, format: 'unknown' });
  });
});

describe('two rows that are one club', () => {
  it('become one, with everything known about both', () => {
    const db = testLedger();
    const reference = referenceClub(db);
    const kept = upsertClub(db, { name: 'River Speakers', city: 'Laval', country: 'CA' }).id;
    const twin = coldClub(db, 'Orateurs de la Rivière', { city: 'Laval-des-Rapides', club_number: '900015' });
    addContact(db, twin, { kind: 'club_inbox', address: 'both@river.example', source: 'given' });
    addContact(db, kept, { kind: 'club_inbox', address: 'both@river.example', source: 'given' });
    addEvidence(db, reference, { kind: 'warm_path', note: 'met at a contest', relatedClubId: twin, observedOn: '2026-12-01' });
    addEvidence(db, twin, { kind: 'other', note: 'maybe the same club', relatedClubId: kept, observedOn: '2026-12-01' });
    logTouch(db, twin, { channel: 'visit', note: 'sat in', at: NOW }, NOW);
    recordOutcome(db, twin, { kind: 'replied', note: 'come again' }, NOW);

    mergeClubs(db, twin, kept, NOW);
    expect(listClubs(db).map((club) => club.id).sort()).toEqual([reference, kept].sort());
    // Its own facts win; what it lacked comes from the other row.
    expect(getClub(db, kept)).toMatchObject({ name: 'River Speakers', city: 'Laval', club_number: '900015', meeting: 'Tue 19:00', format: 'online', status: 'replied' });
    expect(listContacts(db, kept).map((contact) => contact.address).sort()).toEqual(['both@river.example', 'info@orateurs-de-la-rivi-re.example']);
    expect(clubHistory(db, kept).map((item) => item.what)).toEqual(['visit: sat in', 'replied: come again']);
    expect(listEvidence(db, reference)[0].related_club_id).toBe(kept);
    expect(listEvidence(db, kept)[0].related_club_id).toBeNull();
  });

  describe('with a contact both rows hold', () => {
    const pair = () => {
      const db = testLedger();
      const [kept, twin] = ['River Speakers', 'River Speaker Club'].map((name) => upsertClub(db, { name }).id);
      const both = (id) => addContact(db, id, { kind: 'club_inbox', address: 'both@river.example', source: 'given' }, NOW).id;
      return { db, kept, twin, keptContact: both(kept), twinContact: both(twin) };
    };

    it('moves the basis, its note and its date together onto a kept contact that had none', () => {
      const { db, kept, twin, keptContact, twinContact } = pair();
      setBasis(db, twinContact, { basis: 'express', note: 'asked us by email', on: '2026-12-01' });
      mergeClubs(db, twin, kept, NOW);
      expect(listContacts(db, kept)).toHaveLength(1);
      expect(getContact(db, keptContact)).toMatchObject({ basis: 'express', basis_note: 'asked us by email', basis_on: '2026-12-01' });
    });

    it('keeps the kept basis whole, fills its blanks, and writes the other basis down as evidence', () => {
      const { db, kept, twin, keptContact, twinContact } = pair();
      db.prepare('UPDATE contacts SET name = ?, role = ?, verified_on = ? WHERE id = ?').run('Sam', 'President', '2026-11-01', twinContact);
      db.prepare('UPDATE contacts SET name = ? WHERE id = ?').run('Kept Name', keptContact);
      setBasis(db, keptContact, { basis: 'inquiry', note: 'they wrote first', on: '2026-12-05' });
      setBasis(db, twinContact, { basis: 'express', note: 'asked us by email', on: '2026-12-01', source: 'given' });
      db.prepare('UPDATE contacts SET verified_on = ? WHERE id = ?').run('2026-11-01', twinContact);
      mergeClubs(db, twin, kept, NOW);
      expect(getContact(db, keptContact)).toMatchObject({
        name: 'Kept Name', role: 'President', verified_on: '2026-11-01', basis: 'inquiry', basis_note: 'they wrote first', basis_on: '2026-12-05',
      });
      const [note] = listEvidence(db, kept);
      expect(note).toMatchObject({ kind: 'other', observed_on: '2026-12-01' });
      // The note outlives the contact, so it doesn't repeat the address.
      expect(note.note).toContain(`Merged contact ${keptContact}`);
      expect(note.note).not.toContain('@');
      expect(note.note).toContain('express (asked us by email)');
    });

    describe('refused before the merge', () => {
      const problems = (db, contact, club) => contactProblems(getContact(db, contact), getClub(db, club), { now: NOW });
      const inLaval = () => {
        const all = pair();
        for (const id of [all.kept, all.twin]) updateClub(all.db, id, { country: 'CA', city: 'Laval' });
        return all;
      };

      it('stays refused when it was published on a page that refuses solicitation', () => {
        const { db, kept, twin, keptContact, twinContact } = inLaval();
        db.prepare("UPDATE contacts SET source = 'https://river.example/' WHERE id = ?").run(keptContact);
        const source = 'https://900015.toastmastersclubs.org/contact';
        setBasis(db, twinContact, { basis: 'published', note: `published at ${source}`, on: '2026-12-20', source });
        const before = problems(db, twinContact, twin);
        expect(before).toEqual([expect.stringContaining('footer refuses solicitation')]);
        mergeClubs(db, twin, kept, NOW);
        expect(getContact(db, keptContact)).toMatchObject({ basis: 'published', basis_on: '2026-12-20', source, verified_on: '2026-12-20' });
        expect(problems(db, keptContact, kept)).toEqual(before);
        expect(listEvidence(db, kept)[0].note).toContain('this row had it from https://river.example/');
      });

      it.each(['personal', 'event'])("stays refused when the other row says it is %s", (kind) => {
        const { db, kept, twin, keptContact, twinContact } = inLaval();
        setBasis(db, twinContact, { basis: 'published', note: 'on the team page', on: '2026-12-20', source: 'https://river.example/team', kind });
        const before = problems(db, twinContact, twin);
        expect(before).toEqual([expect.stringContaining("a person's own address")]);
        mergeClubs(db, twin, kept, NOW);
        expect(getContact(db, keptContact).kind).toBe(kind);
        expect(problems(db, keptContact, kept)).toEqual(before);
      });

      it('takes the stricter kind also where the kept row has its own basis, and says so', () => {
        const { db, kept, twin, keptContact, twinContact } = inLaval();
        setBasis(db, keptContact, { basis: 'published', note: 'on the contact page', on: '2026-12-20', source: 'https://river.example/contact' });
        db.prepare("UPDATE contacts SET kind = 'personal' WHERE id = ?").run(twinContact);
        expect(problems(db, keptContact, kept)).toEqual([]);
        mergeClubs(db, twin, kept, NOW);
        expect(problems(db, keptContact, kept)).toEqual([expect.stringContaining("a person's own address")]);
        expect(listEvidence(db, kept)[0].note).toContain('this row called it club_inbox, the other row personal, and the stricter one stands');
      });

      it('stays refused in a country that wants a yes first: rows in two countries are two clubs', () => {
        const db = testLedger();
        const kept = coldClub(db, 'River Speakers');
        const abroad = coldClub(db, 'Southern Star', { city: 'Perth', country: 'AU' });
        expect(() => mergeClubs(db, abroad, kept, NOW)).toThrow('Southern Star is in AU and River Speakers in CA, so they are two clubs');
        expect(listClubs(db)).toHaveLength(2);
      });
    });

    it('leaves a recorded basis alone when the old contact has none', () => {
      const { db, kept, twin, keptContact } = pair();
      setBasis(db, keptContact, { basis: 'customer', note: 'paid in 2026', on: '2026-12-05' });
      mergeClubs(db, twin, kept, NOW);
      expect(getContact(db, keptContact)).toMatchObject({ basis: 'customer', basis_note: 'paid in 2026', basis_on: '2026-12-05' });
      expect(listEvidence(db, kept)).toHaveLength(0);
    });

    it('points the messages that went to the old contact at the kept one', () => {
      const { db, kept, twin, keptContact, twinContact } = pair();
      const send = (club, contact) =>
        Number(db.prepare("INSERT INTO messages (club_id, contact_id, channel, status, created_at) VALUES (?, ?, 'email', 'draft', ?)").run(club, contact, NOW.toISOString()).lastInsertRowid);
      const message = send(twin, twinContact);
      mergeClubs(db, twin, kept, NOW);
      expect(db.prepare('SELECT club_id, contact_id FROM messages WHERE id = ?').get(message)).toEqual({ club_id: kept, contact_id: keptContact });
    });
  });

  it('keep the source and the link of evidence both rows hold', () => {
    const db = testLedger();
    const [kept, twin, other] = ['River Speakers', 'River Speaker Club', 'Lake Speakers'].map((name) => upsertClub(db, { name }).id);
    addEvidence(db, kept, { kind: 'public_listing', note: 'listed', observedOn: '2026-12-01' });
    addEvidence(db, twin, { kind: 'public_listing', note: 'listed', sourceUrl: 'https://listing.example/river', relatedClubId: other, observedOn: '2026-12-01' });
    mergeClubs(db, twin, kept, NOW);
    expect(listEvidence(db, kept)).toHaveLength(1);
    expect(listEvidence(db, kept)[0]).toMatchObject({ source_url: 'https://listing.example/river', related_club_id: other });
  });

  it('keep what the kept evidence already says over the old row\'s', () => {
    const db = testLedger();
    const [kept, twin, a, b] = ['River Speakers', 'River Speaker Club', 'Lake Speakers', 'Hill Speakers'].map((name) => upsertClub(db, { name }).id);
    addEvidence(db, kept, { kind: 'warm_path', note: 'knows them', sourceUrl: 'https://kept.example', relatedClubId: a, observedOn: '2026-12-01' });
    addEvidence(db, twin, { kind: 'warm_path', note: 'knows them', sourceUrl: 'https://old.example', relatedClubId: b, observedOn: '2026-12-01' });
    mergeClubs(db, twin, kept, NOW);
    expect(listEvidence(db, kept)[0]).toMatchObject({ source_url: 'https://kept.example', related_club_id: a });
  });

  it('keep the hand edits of both rows in the history', () => {
    const db = testLedger();
    const [kept, twin] = ['River Speakers', 'River Speaker Club'].map((name) => upsertClub(db, { name, usage: 'known' }).id);
    changeClubFromPage(db, kept, { usage: 'active' }, { now: new Date('2026-12-23T10:00:00Z') });
    changeClubFromPage(db, twin, { verified_on: '2026-12-24' }, { now: new Date('2026-12-24T10:00:00Z') });
    mergeClubs(db, twin, kept, NOW);
    expect(clubHistory(db, kept).map((item) => item.what)).toEqual([
      'changed on the outreach page: timer use known -> active',
      'changed on the outreach page: last looked at (empty) -> 2026-12-24',
    ]);
  });

  it('keep a stop that either of them had', () => {
    const db = testLedger();
    const [kept, twin] = ['River Speakers', 'River Speaker Club'].map((name) => upsertClub(db, { name }).id);
    addContact(db, twin, { kind: 'club_inbox', address: 'river@example.com', source: 'given' });
    suppress(db, 'river@example.com', { reason: 'asked' }, NOW);
    mergeClubs(db, twin, kept, NOW);
    expect(getClub(db, kept)).toMatchObject({ status: 'do_not_contact', do_not_contact_on: '2026-12-22', do_not_contact_reason: 'asked' });
  });

  describe('when one of them said no to being named', () => {
    const no = { reference_status: 'declined', reference_note: 'the president took the yes back', reference_on: '2026-12-20' };

    it('keeps the no from the row merged away, with its note and date, and names it in no approved message', () => {
      const db = testLedger();
      const kept = referenceClub(db);
      const twin = upsertClub(db, { name: 'Harbour Lights Montreal', city: 'Montreal', country: 'CA', usage: 'active', ...no }, { now: NOW }).id;
      createCampaign(db, { id: 'pilot', kind: 'cold', steps: STEPS, referenceClubId: kept }, NOW);
      pickClub(db, 'pilot', coldClub(db, 'River Speakers'), { hook: HOOK }, NOW);
      approveDrafts(db, 'pilot', { shown: draftsToReview(db, 'pilot', NOW), by: 'Sam' }, NOW);
      expect(dueMessages(db, 'pilot', NOW).ready).toHaveLength(1);

      mergeClubs(db, twin, kept, NOW);
      expect(getClub(db, kept)).toMatchObject(no);
      expect(listEvidence(db, kept)[0].note).toContain('may be named approved (yes by email from the president, 2026-12-01)');
      const { ready, waiting } = dueMessages(db, 'pilot', NOW);
      expect(ready).toEqual([]);
      expect(waiting[0].why).toContain('the campaign names Harbour Lights Toastmasters, which no longer agrees to be named');
    });

    it('keeps the no of the kept row, whatever the other one says, and writes the yes down', () => {
      const db = testLedger();
      const kept = referenceClub(db, no);
      const twin = referenceClub(db, { name: 'Harbour Lights Montreal' });
      mergeClubs(db, twin, kept, NOW);
      expect(getClub(db, kept)).toMatchObject(no);
      expect(listEvidence(db, kept)[0].note).toContain('approved (yes by email from the president, 2026-12-01)');
    });

    it('never puts one row\'s note under the other row\'s answer', () => {
      const db = testLedger();
      const kept = referenceClub(db, { reference_status: 'not_asked', reference_note: undefined, reference_on: undefined });
      const twin = referenceClub(db, { name: 'Harbour Lights Montreal' });
      mergeClubs(db, twin, kept, NOW);
      expect(getClub(db, kept)).toMatchObject({ reference_status: 'not_asked', reference_note: null, reference_on: null });
      expect(listEvidence(db, kept)[0].note).toContain('approved (yes by email');
    });

    it('takes a no to being shown on the globe the same way, and a yes only where nothing was said', () => {
      const db = testLedger();
      const add = (name, fields) => upsertClub(db, { name, ...fields }).id;
      const kept = add('River Speakers', { display_status: 'approved' });
      mergeClubs(db, add('River Speaker Club', { display_status: 'declined' }), kept, NOW);
      expect(getClub(db, kept).display_status).toBe('declined');
      const blank = add('Hill Speakers');
      mergeClubs(db, referenceClub(db), blank, NOW);
      expect(getClub(db, blank)).toMatchObject({ reference_status: 'approved', reference_note: 'yes by email from the president', reference_on: '2026-12-01' });
    });
  });

  describe('leave a trace of the row that is gone', () => {
    const merged = () => {
      const db = testLedger();
      const kept = upsertClub(db, { name: 'River Speakers', city: 'Laval', notes: 'Met Tue', website: 'https://river.example/' }, { now: NOW }).id;
      const twin = upsertClub(db, { name: 'Les Orateurs', city: 'Laval', notes: 'Their page says NO SOLICITATION', website: 'https://orateurs.example/', meeting: 'Wed' }, { now: NOW }).id;
      return { db, kept, twin };
    };

    it('its name, its notes and what the kept row did not take', () => {
      const { db, kept, twin } = merged();
      mergeClubs(db, twin, kept, NOW);
      expect(getClub(db, kept)).toMatchObject({ name: 'River Speakers', website: 'https://river.example/', meeting: 'Wed', notes: 'Met Tue | From "Les Orateurs": Their page says NO SOLICITATION' });
      expect(listMerged(db, kept)).toEqual([expect.objectContaining({ old_id: twin, name: 'Les Orateurs', website: 'https://orateurs.example/', city: 'Laval' })]);
      expect(listEvidence(db, kept)[0]).toMatchObject({ observed_on: '2026-12-22', note: `Merged with "Les Orateurs" (row ${twin}). No longer on the row: website https://orateurs.example/.` });
    });

    it('its id, which no other club gets', () => {
      const { db, kept, twin } = merged();
      mergeClubs(db, twin, kept, NOW);
      const next = upsertClub(db, { name: 'Unrelated Hilltop' }, { now: NOW }).id;
      expect(next).toBe(twin + 1);
      expect(getClub(db, twin)).toBeNull();
      for (const query of [String(twin), 'Les Orateurs']) expect(() => findClub(db, query)).toThrow(`Les Orateurs was merged into River Speakers. Use its ledger id, ${kept}.`);
    });

    it('also when the kept row is merged into a third one', () => {
      const { db, kept, twin } = merged();
      const third = upsertClub(db, { name: 'River and Lake Speakers', city: 'Laval' }, { now: NOW }).id;
      mergeClubs(db, twin, kept, NOW);
      mergeClubs(db, kept, third, NOW);
      expect(listMerged(db, third).map((row) => row.name)).toEqual(['Les Orateurs', 'River Speakers']);
      expect(mergedAway(db, twin).club.id).toBe(third);
      expect(upsertClub(db, { name: 'Les Orateurs' })).toMatchObject({ id: third, created: false });
    });
  });

  it('are shown before they are merged, and not merged when they changed since', () => {
    const db = testLedger();
    const kept = referenceClub(db);
    const twin = upsertClub(db, {
      name: 'Harbour Lights Montreal', city: 'Westmount', country: 'CA', meeting: 'Wed', notes: 'No mail please', reference_status: 'declined', reference_note: 'by phone', reference_on: '2026-12-20',
    }, { now: NOW }).id;
    for (const [id, address] of [[kept, 'both@harbour.example'], [twin, 'both@harbour.example'], [twin, 'old@harbour.example']]) addContact(db, id, { kind: 'club_inbox', address, source: 'given' }, NOW);
    stopClub(db, twin, { reason: 'asked at a contest' }, NOW);
    db.prepare('UPDATE clubs SET do_not_contact_on = NULL, do_not_contact_reason = NULL WHERE id = ?').run(kept);

    const shown = mergePreview(db, twin, kept);
    expect(shown).toEqual([
      'name: keeps Harbour Lights Toastmasters, and remembers Harbour Lights Montreal',
      'city: keeps Montreal, drops Westmount',
      'meeting: takes Wed',
      'may be named: takes declined (by phone, 2026-12-20), drops approved (yes by email from the president, 2026-12-01)',
      'notes: takes No mail please',
      'left alone since: takes 2026-12-22 (asked at a contest)',
      'contact both@harbour.example: both rows have it',
      'contact old@harbour.example: moves over',
      'do-not-write list: gets every address of both rows, because one of them asked to be left alone',
    ]);
    updateClub(db, twin, { meeting: 'Thu' });
    expect(() => mergeClubs(db, twin, kept, NOW, { shown })).toThrow('changed after it was shown');
    expect(getClub(db, twin)).not.toBeNull();
    mergeClubs(db, twin, kept, NOW, { shown: mergePreview(db, twin, kept) });
    expect(getClub(db, twin)).toBeNull();
    expect(() => mergeClubs(db, twin, kept, NOW)).toThrow('One of the two rows is gone');
  });

  it.each([['the row merged away', true], ['the kept row', false]])('carry a stop on %s to every address of both, and past the purge', (_, stopTwin) => {
    const db = testLedger();
    const kept = coldClub(db, 'River Speakers');
    const twin = coldClub(db, 'Les Orateurs');
    addContact(db, twin, { kind: 'form', address: 'https://orateurs.example/form', source: 'https://orateurs.example' }, NOW);
    // It writes from the inbox of the row that was not stopped.
    const neighbour = coldClub(db, 'Hill Speakers');
    addContact(db, neighbour, { kind: 'club_inbox', address: stopTwin ? 'info@river-speakers.example' : 'info@les-orateurs.example', source: 'https://hill.example/contact' }, NOW);
    stopClub(db, stopTwin ? twin : kept, { reason: 'told us no at the contest' }, daysAgo(10));
    expect(getClub(db, neighbour).do_not_contact_on).toBeNull();

    mergeClubs(db, twin, kept, NOW);
    expect(getClub(db, kept)).toMatchObject({ do_not_contact_on: dateOf(daysAgo(10)), do_not_contact_reason: 'told us no at the contest' });
    expect([...suppressedAddresses(db).keys()].sort()).toEqual(['info@les-orateurs.example', 'info@river-speakers.example']);
    expect(getClub(db, neighbour).status).toBe('do_not_contact');

    const later = daysAgo(-400);
    purgeOldContacts(db, { apply: true, now: later });
    expect(listContacts(db, kept)).toEqual([]);
    for (const address of ['info@les-orateurs.example', 'info@river-speakers.example']) {
      const { id } = addContact(db, neighbour, { kind: 'club_inbox', address, source: 'https://hill.example/contact' }, later);
      expect(contactProblems(getContact(db, id), getClub(db, neighbour), { suppressed: suppressedAddresses(db), now: later })).toEqual(['it is on the do-not-write list']);
    }
  });

  it('are not merged when they are two clubs, or one row, or in a campaign', () => {
    const db = testLedger();
    const [a, b] = ['1', '2'].map((number) => upsertClub(db, { name: `Club ${number}`, club_number: number }).id);
    expect(() => mergeClubs(db, a, b)).toThrow('#1 and #2 are two clubs');
    expect(() => mergeClubs(db, a, a)).toThrow('one row already');
    const reference = referenceClub(db);
    const cold = coldClub(db, 'River Speakers');
    createCampaign(db, { id: 'pilot', name: 'Pilot', kind: 'cold', steps: STEPS, referenceClubId: reference }, NOW);
    pickClub(db, 'pilot', cold, { hook: HOOK }, NOW);
    for (const id of [reference, cold]) expect(() => mergeClubs(db, id, a)).toThrow('is part of campaign pilot');
    expect(listClubs(db)).toHaveLength(4);
  });
});

describe('the last message to a club', () => {
  const time = (text) => new Date(`2026-${text}:00Z`);
  const wrote = (db, club, happened, recorded = happened) => logTouch(db, club, { channel: 'email', note: 'by hand', at: time(happened) }, time(recorded));
  const answers = (db, club, happened, recorded = happened) => recordOutcome(db, club, { kind: 'replied', at: time(happened) }, time(recorded));
  const isAnswered = (db, club) => lastWrittenTo(db, club).answered;

  it('is none before the first one, whatever else happened', () => {
    const db = testLedger();
    const club = coldClub(db, 'River Speakers');
    logTouch(db, club, { channel: 'visit', note: 'sat in', at: NOW }, NOW);
    recordOutcome(db, club, { kind: 'replied' }, NOW);
    expect(lastWrittenTo(db, club)).toBeNull();
  });

  // What is written down by hand has only its day and is kept as noon UTC of it.
  describe.each(['UTC', 'America/Toronto'])('is answered only by what came after it, where it is %s', (zone) => {
    beforeEach(() => vi.stubEnv('TZ', zone));
    afterEach(() => vi.unstubAllEnvs());

    it.each([
      ['an answer of a later day', ['12-01T12:00', '12-01T16:00'], ['12-02T16:00'], true],
      ['an answer of an earlier day', ['12-02T12:00', '12-02T16:00'], ['12-01T16:00'], false],
      ['an answer of an earlier day, written down later', ['12-02T12:00', '12-02T16:00'], ['12-01T12:00', '12-10T16:00'], false],
      ['a message of an earlier day, written down after the answer', ['12-01T12:00', '12-10T16:00'], ['12-03T16:00'], true],
      ['a message of a later day than the answer, both written down afterwards', ['12-05T12:00', '12-10T16:00'], ['12-03T12:00', '12-10T16:05'], false],
      ['one day for both, the message written down first', ['12-01T12:00', '12-10T16:00'], ['12-01T12:00', '12-10T16:05'], true],
      ['one day for both, the answer written down first', ['12-01T12:00', '12-10T16:05'], ['12-01T12:00', '12-10T16:00'], false],
      ['a message logged before noon and answered before noon', ['12-01T12:00', '12-01T08:00'], ['12-01T09:00'], true],
      ['a message logged in the evening, when it is tomorrow in UTC', ['12-02T12:00', '12-02T01:00'], ['12-02T03:00'], true],
    ])('%s', (_, message, answer, expected) => {
      const db = testLedger();
      const club = coldClub(db, 'River Speakers');
      wrote(db, club, ...message);
      answers(db, club, ...answer);
      expect(isAnswered(db, club)).toBe(expected);
    });
  });

  it('is not answered by what the club said to an earlier one', () => {
    const db = testLedger();
    const club = coldClub(db, 'River Speakers');
    wrote(db, club, '11-01T12:00');
    answers(db, club, '11-02T12:00');
    expect(lastWrittenTo(db, club)).toEqual({ at: '2026-11-01T12:00:00.000Z', answered: true });
    wrote(db, club, '11-05T12:00');
    expect(lastWrittenTo(db, club)).toEqual({ at: '2026-11-05T12:00:00.000Z', answered: false });
  });

  it('is the one to any club with the same address, and so is the answer', () => {
    const db = testLedger();
    const [river, hill, lake] = ['River Speakers', 'Hill Speakers', 'Lake Speakers'].map((name) => coldClub(db, name));
    for (const id of [river, hill]) addContact(db, id, { kind: 'club_inbox', address: 'both@example.org', source: 'given' }, NOW);
    answers(db, hill, '11-01T12:00');
    wrote(db, river, '11-05T12:00');
    for (const id of [river, hill]) expect(lastWrittenTo(db, id)).toEqual({ at: '2026-11-05T12:00:00.000Z', answered: false });
    // No address in common, so nothing it says is their answer.
    answers(db, lake, '11-06T12:00');
    expect(isAnswered(db, river)).toBe(false);
    answers(db, hill, '11-07T12:00');
    for (const id of [river, hill]) expect(isAnswered(db, id)).toBe(true);
    expect(lastWrittenTo(db, lake)).toBeNull();
  });

  it.each([
    ['the message and the kept one the answer', 'twin', 'kept'],
    ['the answer and the kept one the message', 'kept', 'twin'],
  ])('is found after a merge when the row merged away had %s', (_, writtenTo, answering) => {
    for (const [answeredOn, expected] of [['11-07T12:00', true], ['11-01T12:00', false]]) {
      const db = testLedger();
      const rows = { kept: coldClub(db, 'River Speakers'), twin: coldClub(db, 'Les Orateurs') };
      wrote(db, rows[writtenTo], '11-05T12:00');
      answers(db, rows[answering], answeredOn);
      mergeClubs(db, rows.twin, rows.kept, NOW);
      expect(lastWrittenTo(db, rows.kept)).toEqual({ at: '2026-11-05T12:00:00.000Z', answered: expected });
    }
  });
});

describe('a merge from before the ledger remembered them', () => {
  const OLD = { oldId: 7, name: 'Les Orateurs', number: '00900015', website: 'https://orateurs.example/' };
  const ledger = () => {
    const db = testLedger();
    return { db, kept: upsertClub(db, { name: 'River Speakers', city: 'Laval', country: 'CA' }, { now: NOW }).id };
  };

  it('is written down by hand, and changes nothing on the club', () => {
    const { db, kept } = ledger();
    const before = getClub(db, kept);
    const { lines } = earlierMerge(db, kept, OLD);
    expect(lines).toEqual([
      `kept row: River Speakers (id ${kept}), which stays as it is`, 'name: Les Orateurs', 'club number: #900015', 'website: https://orateurs.example/', 'row 7: no other club will get that id',
    ]);
    expect(listMerged(db, kept)).toEqual([]);
    recordEarlierMerge(db, kept, OLD, NOW, { shown: lines });
    expect(getClub(db, kept)).toEqual(before);
    expect(listMerged(db, kept)).toEqual([expect.objectContaining({ old_id: 7, name: 'Les Orateurs', club_number: '900015', website: 'https://orateurs.example/' })]);
    expect(listEvidence(db, kept)[0]).toMatchObject({ note: '"Les Orateurs" (row 7) was merged into this one earlier; written down by hand.', observed_on: '2026-12-22' });
    // From now on it is as if the merge had been recorded at the time.
    expect(upsertClub(db, { name: 'Les Orateurs', city: 'Laval' })).toMatchObject({ id: kept, created: false });
    expect(upsertClub(db, { name: 'Unrelated Hilltop' }).id).toBe(8);
    expect(mergedAway(db, 7).club.id).toBe(kept);
  });

  it('keeps the name when another club has the id by now', () => {
    const { db, kept } = ledger();
    const other = upsertClub(db, { name: 'Unrelated Hilltop' }, { now: NOW }).id;
    const old = { oldId: other, name: 'Les Orateurs' };
    const { lines } = earlierMerge(db, kept, old);
    expect(lines.at(-1)).toBe(`row ${other}: not recorded, because that id is Unrelated Hilltop now`);
    recordEarlierMerge(db, kept, old, NOW, { shown: lines });
    expect(mergedAway(db, other)).toBeNull();
    expect(upsertClub(db, { name: 'Les Orateurs', city: 'Laval' }).id).toBe(kept);
    expect(() => earlierMerge(db, kept, old)).toThrow('on record already');
  });

  it('is refused when it can\'t be right', () => {
    const { db, kept } = ledger();
    const other = upsertClub(db, { name: 'Hill Speakers', club_number: '900016' }, { now: NOW }).id;
    const refused = (old) => expect(() => recordEarlierMerge(db, kept, { ...OLD, ...old }, NOW));
    refused({ oldId: kept }).toThrow('is still here');
    refused({ oldId: other, name: 'Hill Speakers', number: undefined }).toThrow(`Row ${other} is still here`);
    refused({ number: '900016' }).toThrow(`#900016 is Hill Speakers (id ${other})`);
    refused({ number: 'nine' }).toThrow('Not a club number');
    refused({ website: 'orateurs' }).toThrow('whole address');
    refused({ name: ' ' }).toThrow('needs a name');
    updateClub(db, kept, { club_number: '900017' });
    refused({}).toThrow('a club has one number');
    recordEarlierMerge(db, kept, { ...OLD, number: undefined }, NOW);
    refused({ number: undefined }).toThrow('Row 7 is on record already: Les Orateurs, merged into River Speakers');
    expect(() => recordEarlierMerge(db, kept, { oldId: 9, name: 'Late Risers' }, NOW, { shown: ['something else'] })).toThrow('changed after this was shown');
    expect(listMerged(db, kept)).toHaveLength(1);
  });
});

describe('a ledger with the shape from before merges were remembered', () => {
  // As that code left it on the disk: 0001 and 0002, and made-up rows.
  const oldLedger = () => {
    const dir = tempDir();
    const old = join(dir, 'migrations');
    mkdirSync(old);
    for (const name of ['0001_ledger.sql', '0002_club_edits.sql']) copyFileSync(join(MIGRATIONS, name), join(old, name));
    const path = join(dir, 'private', 'outreach.db');
    mkdirSync(dirname(path));
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db, old);
    db.exec(`
      INSERT INTO clubs (id, name, name_key, city, country, usage, reference_status, reference_note, reference_on, created_at, updated_at) VALUES
        (1, 'Harbour Lights', 'harbour lights', 'Montreal', 'CA', 'active', 'approved', 'yes by email', '2026-12-01', 'x', 'x'),
        (3, 'River Speakers', 'river speakers', 'Laval', 'CA', 'unknown', 'unknown', NULL, NULL, 'x', 'x'),
        (4, 'Hill Speakers', 'hill speakers', 'Laval', 'CA', 'unknown', 'unknown', NULL, NULL, 'x', 'x');
      UPDATE clubs SET do_not_contact_on = '2026-12-21', do_not_contact_reason = 'complained' WHERE id = 3;
      INSERT INTO contacts (id, club_id, kind, address, source, basis, basis_note, basis_on, created_at) VALUES (5, 3, 'club_inbox', 'info@river.example', 'https://river.example', 'published', 'seen', '2026-12-10', 'x');
      INSERT INTO evidence (club_id, kind, note, related_club_id, observed_on) VALUES (3, 'warm_path', 'met at a contest', 1, '2026-12-01');
      INSERT INTO suppressions VALUES ('info@river.example', 'complained', NULL, 'x');
      INSERT INTO campaigns (id, name, kind, reference_club_id, template, created_at) VALUES ('pilot', 'Pilot', 'cold', 1, '[]', 'x');
      INSERT INTO messages (id, campaign_id, club_id, contact_id, channel, subject, body, status, sent_at, created_at) VALUES (1, 'pilot', 3, 5, 'email', 'S', 'B', 'sent', '2026-12-20T15:00:00.000Z', 'x');
      INSERT INTO outcomes (id, club_id, message_id, campaign_id, kind, at) VALUES
        (1, 3, 1, 'pilot', 'complained', '2026-12-21T15:00:00.000Z'),
        (2, 4, NULL, 'pilot', 'replied', '2026-12-24T09:00:00.000Z'),
        (3, 4, NULL, 'pilot', 'complained', '2026-12-22T12:00:00.000Z');
      INSERT INTO club_edits (club_id, field, old_value, new_value, at) VALUES (3, 'usage', 'known', 'unknown', '2026-12-11T10:00:00.000Z');
      INSERT INTO settings VALUES ('cold_resumed_at', '2026-12-23T15:00:00.000Z');
    `);
    return { db, path, dir };
  };
  const TABLES = ['clubs', 'contacts', 'evidence', 'suppressions', 'campaigns', 'messages', 'club_edits', 'settings'];
  const contents = (db) => Object.fromEntries([...TABLES, 'outcomes'].map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()]));
  const backups = (path) => (existsSync(join(dirname(path), 'backups')) ? readdirSync(join(dirname(path), 'backups')) : []);

  it('is copied first, then takes the new shape with every row as it was', () => {
    const { db: old, path } = oldLedger();
    const before = contents(old);
    old.close();

    const copies = [];
    const db = openLedger(path, { onBackup: (file) => copies.push(file) });
    expect(backups(path)).toHaveLength(1);
    expect(copies).toEqual([join(dirname(path), 'backups', backups(path)[0])]);
    expect(copies[0]).toContain('before-update');
    expect([statSync(path), statSync(copies[0])].map((file) => file.mode & 0o777)).toEqual([0o600, 0o600]);
    const copy = new DatabaseSync(copies[0], { readOnly: true });
    expect(contents(copy)).toEqual(before);
    expect(copy.prepare("SELECT 1 FROM sqlite_master WHERE name = 'merged_clubs'").get()).toBeUndefined();
    copy.close();

    const after = contents(db);
    for (const table of TABLES) expect(after[table]).toEqual(before[table]);
    expect(after.outcomes.map(({ recorded_at: _, ...row }) => row)).toEqual(before.outcomes);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.prepare('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }]);
    db.close();

    // The next command finds nothing to do, and makes no other copy.
    openLedger(path, { onBackup: (file) => copies.push(file) }).close();
    expect(copies).toHaveLength(1);
  });

  it('counts an old answer from the latest day it can have been written down before', () => {
    const { db: old, path } = oldLedger();
    old.close();
    const db = openLedger(path);
    // The third was dated the 22nd, and written after one of the 24th.
    expect(db.prepare('SELECT recorded_at FROM outcomes ORDER BY id').all().map((row) => row.recorded_at.slice(0, 10))).toEqual(['2026-12-21', '2026-12-24', '2026-12-24']);
    expect(coldPause(db)).toBe('1 marked as spam');
    db.close();
  });

  it('works as a new one from then on', () => {
    const { db: old, path } = oldLedger();
    old.close();
    const db = openLedger(path);
    mergeClubs(db, 4, 3, NOW);
    expect(listMerged(db, 3).map((row) => row.name)).toEqual(['Hill Speakers']);
    expect(upsertClub(db, { name: 'Unrelated Hilltop' }).id).toBe(5);
    recordOutcome(db, 1, { kind: 'replied' }, NOW);
    db.close();
  });

  it('is left as it was when the change fails, or when it can\'t be copied', () => {
    const { db: old, path, dir } = oldLedger();
    const before = contents(old);
    old.close();
    const broken = join(dir, 'broken');
    mkdirSync(broken);
    for (const name of ['0001_ledger.sql', '0002_club_edits.sql']) copyFileSync(join(MIGRATIONS, name), join(broken, name));
    writeFileSync(join(broken, '0003_broken.sql'), 'ALTER TABLE outcomes ADD COLUMN recorded_at TEXT; UPDATE nowhere SET x = 1;');
    const unchanged = () => {
      const db = new DatabaseSync(path);
      expect(contents(db)).toEqual(before);
      expect(db.prepare('SELECT COUNT(*) AS n FROM ledger_migrations').get().n).toBe(2);
      db.close();
    };
    expect(() => openLedger(path, { migrations: broken })).toThrow('nowhere');
    unchanged();
    rmSync(join(dirname(path), 'backups'), { recursive: true });
    writeFileSync(join(dirname(path), 'backups'), 'a file where the folder should be');
    expect(() => openLedger(path)).toThrow();
    unchanged();
  });

  it('is not copied when it is new', () => {
    const path = join(tempDir(), 'outreach.db');
    openLedger(path).close();
    expect(backups(path)).toEqual([]);
  });
});

describe('a ledger made before hand edits were recorded', () => {
  it('still opens, keeps its clubs, and takes the new table', () => {
    const old = join(tempDir(), 'old');
    mkdirSync(old);
    copyFileSync(join(MIGRATIONS, '0001_ledger.sql'), join(old, '0001_ledger.sql'));
    const db = new DatabaseSync(':memory:');
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db, old);
    db.prepare("INSERT INTO clubs (name, name_key, created_at, updated_at) VALUES ('River Speakers', 'river speakers', 'x', 'x')").run();
    migrate(db);
    expect(db.prepare('SELECT name FROM clubs').all()).toEqual([{ name: 'River Speakers' }]);
    changeClubFromPage(db, 1, { usage: 'known' }, { now: NOW });
    expect(clubHistory(db, 1)).toHaveLength(1);
  });
});

describe('evidence', () => {
  it('is kept once, and a kind that does not exist is refused, not dropped', () => {
    const db = testLedger();
    const { id } = upsertClub(db, { name: 'Harbour Lights' });
    for (let i = 0; i < 2; i += 1) addEvidence(db, id, { kind: 'demo', note: 'guest timer', observedOn: '2026-12-02' });
    expect(listEvidence(db, id)).toHaveLength(1);
    expect(() => addEvidence(db, id, { kind: 'warmpath', note: 'x', observedOn: '2026-12-02' })).toThrow('CHECK constraint failed: kind IN');
  });
});

describe('the status of a club', () => {
  it('follows the facts, and "do not contact" beats all of them', () => {
    const db = testLedger();
    const status = (id) => getClub(db, id).status;
    const { id } = upsertClub(db, { name: 'Harbour Lights' });
    expect(status(id)).toBe('unknown');
    updateClub(db, id, { verified_on: '2026-12-01' });
    expect(status(id)).toBe('not_contacted');
    addEvidence(db, id, { kind: 'demo', note: 'guest timer', observedOn: '2026-12-02' });
    expect(status(id)).toBe('demoed');
    updateClub(db, id, { usage: 'active' });
    expect(status(id)).toBe('active_user');
    addContact(db, id, { kind: 'club_inbox', address: 'club@harbour.example', source: 'given at the demo' });
    suppress(db, 'club@harbour.example', { reason: 'asked' });
    expect(status(id)).toBe('do_not_contact');
  });
});

describe('contacts', () => {
  it('start with no basis, and a basis needs its evidence', () => {
    const db = testLedger();
    const { id } = upsertClub(db, { name: 'Harbour Lights' });
    const contact = addContact(db, id, { kind: 'club_inbox', address: ' Info@Harbour.example ', source: 'a list' });
    expect(getContact(db, contact.id)).toMatchObject({ address: 'info@harbour.example', basis: 'unknown' });
    expect(() => setBasis(db, contact.id, { basis: 'express', note: '', on: '2026-12-01' })).toThrow('needs its evidence');
    expect(() => setBasis(db, contact.id, { basis: 'published', note: 'on their site', on: '2026-12-01' })).toThrow('needs the web page');
    expect(() => addContact(db, id, { kind: 'club_inbox', address: 'x@y.example', source: '' })).toThrow('needs its source');
    expect(addContact(db, id, { kind: 'club_inbox', address: 'info@harbour.example', source: 'again' })).toEqual({ id: contact.id, created: false });
  });

  it('a stop covers every club that shares the address; a bounce covers the address only', () => {
    const db = testLedger();
    const a = upsertClub(db, { name: 'Harbour Lights' }).id;
    const b = upsertClub(db, { name: 'River Speakers' }).id;
    for (const id of [a, b]) addContact(db, id, { kind: 'personal', address: 'pat@example.com', source: 'given' });
    addContact(db, b, { kind: 'club_inbox', address: 'river@example.com', source: 'given' });
    suppress(db, 'river@example.com', { reason: 'bounced' });
    expect(getClub(db, b).do_not_contact_on).toBeNull();
    suppress(db, 'Pat@example.com', { reason: 'opted_out' });
    expect(getClub(db, a).do_not_contact_reason).toBe('opted_out');
    expect(getClub(db, b).do_not_contact_reason).toBe('opted_out');
  });

  it("takes whose address it is from the page, over what a list guessed", () => {
    const db = testLedger();
    const { id } = upsertClub(db, { name: 'River Speakers' });
    const contact = addContact(db, id, { kind: 'personal', address: 'river@mail.example', source: 'a list' });
    const page = { basis: 'published', note: 'the club inbox', on: '2026-12-01', source: 'https://river.example/contact' };
    setBasis(db, contact.id, page);
    expect(getContact(db, contact.id).kind).toBe('personal');
    setBasis(db, contact.id, { ...page, kind: 'club_inbox' });
    expect(getContact(db, contact.id).kind).toBe('club_inbox');
  });
});

describe("the app's own records", () => {
  it('carry an unsubscribe over, and show which clubs already have the app', () => {
    const db = testLedger();
    const gone = coldClub(db, 'Gone Quiet');
    const user = coldClub(db, 'Already Users');
    const other = coldClub(db, 'Never Heard');
    const audience = {
      contacts: [
        { uid: 'u1', record: { email: 'INFO@gone-quiet.example' } },
        { uid: 'u2', record: { email: 'info@already-users.example' } },
        { uid: 'u3', record: { email: 'stranger@example.com' } },
        { uid: 'u4', record: null },
      ],
      optOuts: new Set(['u1', 'u3']),
    };
    expect(applyAppRecords(db, audience, NOW)).toEqual({ suppressed: 1, users: 2 });
    expect(getClub(db, gone).status).toBe('do_not_contact');
    expect(getClub(db, user).status).toBe('signed_up');
    expect(getClub(db, other).usage).toBe('unknown');
    // Nothing about people outside the ledger is copied into it.
    expect([...suppressedAddresses(db).keys()]).toEqual(['info@gone-quiet.example']);
    expect(listContacts(db, user)).toHaveLength(1);
    expect(listEvidence(db, user)[0].note).not.toContain('@');
    expect(applyAppRecords(db, audience, NOW)).toEqual({ suppressed: 0, users: 0 });
  });
});
