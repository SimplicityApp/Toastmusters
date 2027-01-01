// The outreach command itself: where a person has to type a yes (`npm run outreach -- approve`,
// `merge`, `record-merge`), and which club each command takes a name for. It runs on a made-up
// ledger in a temporary folder (OUTREACH_DB).
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCampaign, draftsToReview, pickClub } from './lib/outreach/campaigns.mjs';
import { openLedger } from './lib/outreach/db.mjs';
import { getClub, listClubs, listContacts, listMerged, mergeClubs, setBasis, setSetting, updateClub, upsertClub } from './lib/outreach/ledger.mjs';
import { HOOK, coldClub, dateOf, daysAgo } from './lib/outreach/test-ledger.mjs';

const COMMAND = fileURLToPath(new URL('./outreach.mjs', import.meta.url));
// What it asks, it asks a person: tell it that this pipe is one.
const AT_A_TERMINAL = 'data:text/javascript,process.stdin.isTTY=true';

let dir;
let path;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'outreach-command-'));
  path = join(dir, 'outreach.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Do something with the ledger, and close it again before a command opens it. */
function ledger(work) {
  const db = openLedger(path);
  try {
    return work(db);
  } finally {
    db.close();
  }
}

/** Run a command to its end. `answer` is typed when it asks, after `meanwhile` is done. */
function outreach(args, { answer = null, meanwhile = async () => {} } = {}) {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...(answer === null ? [] : ['--import', AT_A_TERMINAL]), COMMAND, ...args], {
      env: { ...process.env, OUTREACH_DB: path },
    });
    let out = '';
    let asked = false;
    child.on('error', failed);
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (answer === null || asked || !/Type \w+: $/.test(out)) return;
      asked = true;
      meanwhile().then(() => child.stdin.end(`${answer}\n`), failed);
    });
    child.on('close', (code) => done({ code, out }));
  });
}
const backups = () => (existsSync(join(dir, 'backups')) ? readdirSync(join(dir, 'backups')) : []);

/** Who the messages are from. */
function setSender(db) {
  const settings = { sender_name: 'Sam Sender', business_name: 'Example Inc.', postal_address: '1 Main St', sender_address: 'sam@example.com', cold_sender_address: 'sam@outreach.example' };
  for (const [name, value] of Object.entries(settings)) setSetting(db, name, value);
}

describe('approve', () => {
  const pilot = () =>
    ledger((db) => {
      const now = new Date();
      setSender(db);
      const club = coldClub(db, 'River Speakers', { verified_on: dateOf(now) });
      createCampaign(db, { id: 'pilot', kind: 'cold', steps: [{ subject: 'Shown subject', body: '{hook}' }] }, now);
      return pickClub(db, 'pilot', club, { hook: HOOK }, now)[0];
    });

  it('approves nothing when a message was changed while it waited for the answer', async () => {
    const id = pilot();
    const { code, out } = await outreach(['approve', 'pilot', '--by', 'Sam'], {
      answer: '1',
      meanwhile: async () => expect((await outreach(['edit', String(id), '--subject', 'Never shown'])).out).toContain('changed'),
    });
    expect(out).toContain('Subject: Shown subject');
    expect(out).toContain(`Not approved. Message ${id} changed after it was shown. Review it again.`);
    expect(code).toBe(1);
    ledger((db) => expect(draftsToReview(db, 'pilot')).toEqual([expect.objectContaining({ subject: 'Never shown', status: 'draft' })]));
  });

  it('approves what was shown, on the typed number', async () => {
    pilot();
    expect((await outreach(['approve', 'pilot', '--by', 'Sam'], { answer: '2' })).out).toContain('Not approved.');
    expect(await outreach(['approve', 'pilot', '--by', 'Sam'], { answer: '1' })).toEqual({ code: 0, out: expect.stringContaining('Approved 1 message(s).') });
    ledger((db) => expect(draftsToReview(db, 'pilot')).toEqual([]));
  });
});

describe('a warm message', () => {
  it('is refused while the last one has no answer, when it is drafted and when it is sent', async () => {
    const now = new Date();
    const earlier = dateOf(daysAgo(40, now));
    ledger((db) => {
      setSender(db);
      const club = coldClub(db, 'River Speakers', { usage: 'active' });
      setBasis(db, listContacts(db, club)[0].id, { basis: 'express', note: 'asked for news', on: dateOf(now) });
      createCampaign(db, { id: 'news', kind: 'warm', steps: [{ subject: 'News', body: '{hook}' }] }, now);
    });
    const pick = () => outreach(['pick', 'news', 'River Speakers', '--hook', HOOK]);
    await outreach(['log', 'River Speakers', '--channel', 'email', '--note', 'by hand', '--on', earlier]);
    expect(await pick()).toEqual({ code: 1, out: `River Speakers, message 1: written to on ${earlier}, less than 180 days ago, and no answer is recorded since.\n` });

    await outreach(['outcome', 'River Speakers', 'replied', '--note', 'glad to hear more']);
    expect((await pick()).code).toBe(0);
    expect((await outreach(['approve', 'news', '--by', 'Sam'], { answer: '1' })).code).toBe(0);
    const [id] = ledger((db) => db.prepare("SELECT id FROM messages WHERE status = 'approved'").all().map((row) => String(row.id)));
    await outreach(['log', 'River Speakers', '--channel', 'email', '--note', 'thanked them']);
    expect(await outreach(['sent', id])).toEqual({ code: 1, out: expect.stringContaining('less than 180 days ago, and no answer is recorded since') });
  });
});

describe('merge', () => {
  const rows = () =>
    ledger((db) => [
      upsertClub(db, { name: 'River Speakers', city: 'Laval', country: 'CA', lat: 45.6, lon: -73.75, website: 'https://river.example/' }).id,
      upsertClub(db, { name: 'Les Orateurs', city: 'Longueuil', country: 'CA', lat: 45.53, lon: -73.52, website: 'https://orateurs.example/', notes: 'No mail please' }).id,
    ]);

  it('shows what differs, asks, copies the ledger, and only then deletes the row', async () => {
    const [kept, twin] = rows();
    const { code, out } = await outreach(['merge', String(twin), '--into', String(kept)], { answer: String(twin) });
    expect(code).toBe(0);
    for (const shown of [
      'distance: 20 km', 'name: keeps River Speakers, and remembers Les Orateurs', 'city: keeps Laval, drops Longueuil', 'website: keeps https://river.example/, drops https://orateurs.example/', 'notes: takes No mail please',
    ]) expect(out).toContain(shown);
    expect(out.indexOf('drops')).toBeLessThan(out.indexOf('Are these one club?'));
    ledger((db) => expect(listClubs(db).map((club) => club.id)).toEqual([kept]));

    const [copy] = backups();
    expect(out).toContain(copy);
    const before = openLedger(join(dir, 'backups', copy));
    expect(getClub(before, twin).name).toBe('Les Orateurs');
    before.close();
    expect((await outreach(['club', String(kept)])).out).toMatch(/merged into it +Les Orateurs \(row 2\), \d{4}-\d{2}-\d{2}/);
    expect(await outreach(['club', String(twin)])).toEqual({ code: 1, out: `Les Orateurs was merged into River Speakers. Use its ledger id, ${kept}.\n` });
  });

  it('does nothing on another answer, without a person, or when a row changed meanwhile', async () => {
    const [kept, twin] = rows();
    const args = ['merge', String(twin), '--into', String(kept)];
    expect((await outreach(args, { answer: 'yes' })).out).toContain('Not merged.');
    expect(await outreach(args)).toEqual({ code: 1, out: expect.stringContaining('needs a person at a terminal') });
    expect(backups()).toEqual([]);
    const changed = await outreach(args, { answer: String(twin), meanwhile: () => outreach(['set', String(twin), 'meeting=Wed']) });
    expect(changed).toEqual({ code: 1, out: expect.stringContaining('changed after it was shown') });
    ledger((db) => expect(listClubs(db)).toHaveLength(2));
  });
});

describe('record-merge', () => {
  it('shows what it will write, asks, copies the ledger, and lets the next search find the club', async () => {
    const kept = ledger((db) => upsertClub(db, { name: 'River Speakers', city: 'Laval', country: 'CA' }).id);
    const args = ['record-merge', '212', '--into', 'River Speakers', '--name', 'Les Orateurs', '--number', '900015', '--website', 'https://orateurs.example/'];
    expect((await outreach(args, { answer: 'no' })).out).toContain('Not recorded.');
    expect(await outreach(args)).toEqual({ code: 1, out: expect.stringContaining('needs a person at a terminal') });
    expect(backups()).toEqual([]);
    ledger((db) => expect(listMerged(db, kept)).toEqual([]));

    const { code, out } = await outreach(args, { answer: '212' });
    expect(code).toBe(0);
    for (const shown of [`River Speakers (id ${kept}), which stays as it is`, 'name: Les Orateurs', 'club number: #900015', 'website: https://orateurs.example/']) expect(out).toContain(shown);
    expect(backups()).toHaveLength(1);
    ledger((db) => expect(listMerged(db, kept)).toEqual([expect.objectContaining({ old_id: 212, name: 'Les Orateurs', club_number: '900015', website: 'https://orateurs.example/' })]));

    const search = join(dir, 'laval.json');
    writeFileSync(search, JSON.stringify({ businesses: [{ title: 'Les Orateurs', url: 'https://orateurs.example/', address: '1 Rue Exemple, Laval, Quebec H7N 1A1', latitude: 45.6, longitude: -73.75 }] }));
    expect((await outreach(['capture', search])).out).toContain(`Taken for a club that is here:\n  Les Orateurs (Laval) is River Speakers in Laval (id ${kept}), that club was once filed as Les Orateurs; filled in region, lat, lon, website`);
    ledger((db) => expect(listClubs(db)).toHaveLength(1));
  });
});

describe('the club a command means', () => {
  // River Speakers was also filed as Les Orateurs, and Les Orateurs de Sherbrooke is another club.
  const rows = () =>
    ledger((db) => {
      const [kept, twin, other] = ['River Speakers', 'Les Orateurs', 'Les Orateurs de Sherbrooke'].map((name) => upsertClub(db, { name, country: 'CA' }).id);
      mergeClubs(db, twin, kept);
      return { kept, twin, other };
    });
  const TABLES = ['clubs', 'contacts', 'evidence', 'suppressions', 'campaigns', 'messages', 'outcomes', 'club_edits', 'merged_clubs'];
  const contents = () => ledger((db) => Object.fromEntries(TABLES.map((table) => [table, db.prepare(`SELECT * FROM ${table}`).all()])));
  const statuses = () => ledger((db) => Object.fromEntries(listClubs(db).map((club) => [club.name, club.status])));

  it('is not another one when a merged club asks to stop by its old name', async () => {
    const { kept } = rows();
    const before = contents();
    expect(await outreach(['stop', 'Les Orateurs', '--reason', 'asked by mail'])).toEqual({ code: 1, out: `Les Orateurs was merged into River Speakers. Use its ledger id, ${kept}.\n` });
    expect(contents()).toEqual(before);
    expect(await outreach(['stop', String(kept), '--reason', 'asked by mail'])).toEqual({ code: 0, out: expect.stringContaining('Marked do not contact: River Speakers.') });
    expect(statuses()).toEqual({ 'River Speakers': 'do_not_contact', 'Les Orateurs de Sherbrooke': 'unknown' });
  });

  const WRITES = [
    ['set', (club) => ['set', club, 'meeting=Wed']],
    ['evidence', (club) => ['evidence', club, '--kind', 'other', '--note', 'seen']],
    ['evidence --with', (club) => ['evidence', 'River Speakers', '--kind', 'warm_path', '--note', 'met', '--with', club]],
    ['contact', (club) => ['contact', club, '--kind', 'club_inbox', '--address', 'info@orateurs.example', '--source', 'given']],
    ['reference', (club) => ['reference', club, '--yes', '--note', 'by mail', '--on', '2026-12-22']],
    ['stop', (club) => ['stop', club, '--reason', 'asked by mail']],
    ['log', (club) => ['log', club, '--channel', 'visit', '--note', 'went there']],
    ['outcome', (club) => ['outcome', club, 'declined']],
    ['campaign --reference', (club) => ['campaign', 'pilot', '--template', 'nearby-club', '--reference', club]],
    ['pick', (club) => ['pick', 'pilot', club, '--hook', HOOK]],
    ['unpick', (club) => ['unpick', 'pilot', club]],
  ];
  it.each(WRITES)('is never guessed from a part of a name by "%s", which writes', async (_, args) => {
    const { other } = rows();
    const before = contents();
    expect(await outreach(args('Sherbrooke'))).toEqual({
      code: 1, out: `No club is called "Sherbrooke". That is a part of the name Les Orateurs de Sherbrooke (id ${other}). If you mean that club, use its id or its whole name.\n`,
    });
    expect(contents()).toEqual(before);
  });

  it('can be given by its whole name, its number or its id to stop it', async () => {
    const { other } = rows();
    ledger((db) => upsertClub(db, { name: 'Hill Speakers', club_number: '900015' }));
    const asked = await Promise.all(['Les Orateurs de Sherbrooke', '#900015'].map((club) => outreach(['stop', club, '--reason', 'asked by mail'])));
    expect(asked.map(({ code }) => code)).toEqual([0, 0]);
    expect(statuses()).toEqual({ 'River Speakers': 'unknown', 'Les Orateurs de Sherbrooke': 'do_not_contact', 'Hill Speakers': 'do_not_contact' });
    expect((await outreach(['stop', String(other), '--reason', 'asked again'])).out).toContain('Marked do not contact: Les Orateurs de Sherbrooke.');
  });

  it('may be given by a part of its name where nothing is written before a yes', async () => {
    const { other } = rows();
    ledger((db) => updateClub(db, other, { usage: 'active' }));
    const before = contents();
    const [club, near, merge, record] = await Promise.all([
      outreach(['club', 'Sherbrooke']),
      outreach(['near', 'Sherbrooke']),
      outreach(['merge', 'River', '--into', 'Sherbrooke'], { answer: 'no' }),
      outreach(['record-merge', '70', '--into', 'Sherbrooke', '--name', 'Late Risers'], { answer: 'no' }),
    ]);
    expect(club.out).toContain('Les Orateurs de Sherbrooke');
    expect(near.out).toContain('Near Les Orateurs de Sherbrooke');
    expect(merge.out).toContain(`Row 1 becomes part of row ${other}`);
    expect(merge.out).toContain('Not merged.');
    expect(record.out).toContain(`kept row: Les Orateurs de Sherbrooke (id ${other})`);
    expect(record.out).toContain('Not recorded.');
    expect(contents()).toEqual(before);
  });
});
