import { afterEach, describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupLedger, ledgerPath, openLedger } from './db.mjs';
import {
  addContact, addEvidence, applyAppRecords, findClub, getClub, getContact, listContacts, listEvidence, setBasis, suppress,
  suppressedAddresses, updateClub, upsertClub,
} from './ledger.mjs';
import { NOW, coldClub, referenceClub, testLedger } from './test-ledger.mjs';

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
