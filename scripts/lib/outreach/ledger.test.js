import { afterEach, describe, it, expect } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCampaign, logTouch, pickClub, recordOutcome } from './campaigns.mjs';
import { DatabaseSync } from 'node:sqlite';
import { backupLedger, ledgerPath, migrate, openLedger, plainly } from './db.mjs';
import {
  addContact, addEvidence, applyAppRecords, clubHistory, changeClubFromPage, findClub, getClub, getContact, listClubs, listContacts, listEvidence, mergeClubs, setBasis,
  suppress, suppressedAddresses, updateClub, upsertClub,
} from './ledger.mjs';
import { HOOK, NOW, STEPS, coldClub, referenceClub, testLedger } from './test-ledger.mjs';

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
    expect(() => findClub(db, 'art')).toThrow('No club matches');
    expect(findClub(db, 'smart speakers').id).toBe(smart);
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
      expect(note.note).toContain('both@river.example');
      expect(note.note).toContain('express (asked us by email)');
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
