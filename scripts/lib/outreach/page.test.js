import { request as httpRequest } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coldPause, createCampaign, draftsToReview, approveDrafts, dueMessages, markSent, pickClub, resumeCold } from './campaigns.mjs';
import { clubHistory, getClub, lastWrittenTo, listClubs, listContacts, listEvidence, mergeClubs, suppressedAddresses, upsertClub } from './ledger.mjs';
import { listen, pageServer } from './page.mjs';
import { coldClub, daysAgo, HOOK, NOW, referenceClub, STEPS, testLedger } from './test-ledger.mjs';

let db;
let server;
let home;
let clock;

beforeEach(async () => {
  db = testLedger();
  clock = NOW;
  server = pageServer(db, { clock: () => clock });
  home = await listen(server, 0);
});
afterEach(() => new Promise((done) => {
  server.close(done);
  server.closeAllConnections();
}));

const get = async (path) => (await fetch(new URL(path, home))).json();
/** What the page does: its own address as the origin, JSON as the type. */
async function post(path, body, headers = {}) {
  const response = await fetch(new URL(path, home), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: new URL(home).origin, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: response.status, ...(await response.json()) };
}
/** fetch won't send another Host, so this goes one level lower. */
const statusAs = (host) => new Promise((done, failed) => {
  httpRequest(new URL('/api/clubs', home), { headers: { Host: host } }, (response) => {
    response.resume();
    done(response.statusCode);
  }).on('error', failed).end();
});

describe('who it answers', () => {
  it('listens on this computer only', () => {
    expect(server.address().address).toBe('127.0.0.1');
  });

  it('refuses a request made under another name', async () => {
    const { port } = new URL(home);
    expect(await statusAs(`127.0.0.1:${port}`)).toBe(200);
    expect(await statusAs(`localhost:${port}`)).toBe(200);
    expect(await statusAs(`evil.example:${port}`)).toBe(403);
    expect(await statusAs('127.0.0.1:1')).toBe(403);
  });

  it('refuses a change that did not come from the page itself', async () => {
    const id = coldClub(db, 'Riverbend Speakers');
    const body = { fields: { notes: 'from elsewhere' } };
    expect((await post(`/api/clubs/${id}/change`, body, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(`/api/clubs/${id}/change`, body, { 'Content-Type': 'text/plain' })).status).toBe(403);
    const { status } = await fetch(new URL(`/api/clubs/${id}/change`, home), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(status).toBe(403);
    expect(getClub(db, id).notes).toBe(null);
  });

  it('serves the page with nothing from outside allowed', async () => {
    for (const [path, type] of [['/', 'text/html'], ['/page.js', 'text/javascript'], ['/page.css', 'text/css']]) {
      const response = await fetch(new URL(path, home));
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain(type);
      expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(await response.text()).not.toMatch(/(src|href)="https?:/);
    }
  });

  it('serves nothing else', async () => {
    for (const path of ['/page.mjs', '/../outreach.mjs', '/api/clubs/999', '/api/settings']) expect((await fetch(new URL(path, home))).status).toBe(404);
    const id = coldClub(db, 'Riverbend Speakers');
    expect((await post(`/api/clubs/${id}/approve`, {})).status).toBe(405);
    expect((await fetch(new URL(`/api/clubs/${id}`, home), { method: 'DELETE' })).status).toBe(405);
  });

  it('says so when the port is taken', async () => {
    await expect(listen(pageServer(db), Number(new URL(home).port))).rejects.toThrow('--port');
  });
});

describe('what it shows', () => {
  it('lists every club with where it stands and who could introduce it', async () => {
    const reference = referenceClub(db);
    const near = coldClub(db, 'Riverbend Speakers');
    const far = coldClub(db, 'Southern Star', { city: 'Perth', country: 'AU', district: '17', division: 'A', area: '1' });
    const { clubs, today, paused } = await get('/api/clubs');
    expect(today).toBe('2026-12-22');
    expect(paused).toBe(null);
    const by = Object.fromEntries(clubs.map((club) => [club.id, club]));
    expect(by[near].leads[0]).toMatchObject({ id: reference, name: 'Harbour Lights Toastmasters' });
    expect(by[near].leads[0].why.length).toBeGreaterThan(0);
    expect(by[far].leads).toEqual([]);
    expect(by[reference]).toMatchObject({ status: 'active_user', leads: [] });
  });

  it('names the province once, however the list had it', async () => {
    const id = coldClub(db, 'Quayside Speakers', { city: 'Montreal QC (by the port)', region: 'QC' });
    expect((await get('/api/clubs')).clubs.find((club) => club.id === id)).toMatchObject({ town: 'Montreal, QC', city: 'Montreal QC (by the port)' });
  });

  it('still says which club is near one that was visited, or that nobody can reach yet', async () => {
    referenceClub(db);
    const visited = coldClub(db, 'Riverbend Speakers');
    await post(`/api/clubs/${visited}/event`, { what: 'email', note: 'Wrote to their inbox', on: '2026-12-21' });
    const { id: unreachable } = upsertClub(db, { name: 'Hilltop', city: 'Montreal', country: 'CA' }, { now: NOW });
    const { clubs } = await get('/api/clubs');
    for (const id of [visited, unreachable]) expect(clubs.find((club) => club.id === id).leads[0].name).toBe('Harbour Lights Toastmasters');
  });

  it('shows one club whole, with what stands against each address', async () => {
    const id = coldClub(db, 'Riverbend Speakers', {}, { basis: null });
    const club = await get(`/api/clubs/${id}`);
    expect(club.contacts[0].address).toBe('info@riverbend-speakers.example');
    expect(club.contacts[0].problems.length).toBeGreaterThan(0);
    expect(club).toMatchObject({ evidence: [], history: [], sharing: [] });
  });
});

describe('what it changes', () => {
  it('adds a club, and says where it came from', async () => {
    const { status, id } = await post('/api/clubs', { fields: { name: 'Riverbend Speakers', city: 'Laval', country: 'Canada' } });
    expect(status).toBe(200);
    expect(getClub(db, id)).toMatchObject({ name: 'Riverbend Speakers', country: 'CA' });
    expect((await get(`/api/clubs/${id}`)).evidence[0]).toMatchObject({ note: 'added on the page', observed_on: '2026-12-22' });
  });

  it('asks before adding a club it may already have', async () => {
    const id = coldClub(db, 'Riverbend Speakers');
    const fields = { name: 'Riverbend Speaker Toastmasters Club', city: 'Laval', country: 'CA' };
    expect(await post('/api/clubs', { fields })).toMatchObject({ status: 409, twin: id, error: expect.stringContaining('Riverbend Speakers') });
    expect(listClubs(db)).toHaveLength(1);
    expect((await post('/api/clubs', { fields, isAnother: true })).status).toBe(200);
    expect(listClubs(db)).toHaveLength(2);
  });

  it('asks before adding a club that was merged into another one', async () => {
    const kept = coldClub(db, 'River Speakers');
    mergeClubs(db, coldClub(db, 'Les Orateurs'), kept, NOW);
    expect(await post('/api/clubs', { fields: { name: 'Les Orateurs', city: 'Laval', country: 'CA' } })).toMatchObject({
      status: 409, twin: kept, error: 'This may be River Speakers in Laval, which is already here: that club was once filed as Les Orateurs.',
    });
    expect(await get(`/api/clubs/${kept}`)).toMatchObject({ formerly: ['Les Orateurs'] });
  });

  it('sends what was meant for a merged row to no other club, and says where it went', async () => {
    const kept = coldClub(db, 'River Speakers');
    const twin = coldClub(db, 'Les Orateurs');
    mergeClubs(db, twin, kept, NOW);
    const newest = coldClub(db, 'Unrelated Hilltop');
    for (const [action, body] of [['stop', { note: 'told us no' }], ['change', { fields: { notes: 'x' } }], ['event', { what: 'opted_out', on: '2026-12-22' }]]) {
      expect(await post(`/api/clubs/${twin}/${action}`, body)).toMatchObject({ status: 410, merged: kept, error: expect.stringContaining('Les Orateurs was merged into River Speakers') });
    }
    for (const id of [kept, newest]) expect(getClub(db, id)).toMatchObject({ do_not_contact_on: null, notes: null });
  });

  it('changes and clears facts, and only those meant for the page', async () => {
    const id = coldClub(db, 'Riverbend Speakers');
    await post(`/api/clubs/${id}/change`, { fields: { follow_up_on: '2027-01-05', notes: 'Ask after the holidays', meeting: '' } });
    expect(getClub(db, id)).toMatchObject({ follow_up_on: '2027-01-05', notes: 'Ask after the holidays', meeting: null });
    expect(await post(`/api/clubs/${id}/change`, { fields: { reference_status: 'approved' } })).toMatchObject({ status: 400, error: expect.stringContaining('reference_status') });
    expect((await post(`/api/clubs/${id}/change`, { fields: { website: 'javascript:alert(1)' } })).status).toBe(400);
    expect((await post(`/api/clubs/${id}/change`, { fields: { format: 'on the moon' } })).error).toMatch(/^format must be one of/);
  });

  describe('a hand edit of usage or verified_on', () => {
    const edits = (id) => clubHistory(db, id).filter((item) => item.what.startsWith('changed on the outreach page'));
    const count = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

    it('goes into the club history, one entry per changed field, with old value, new value and the time', async () => {
      const id = coldClub(db, 'Riverbend Speakers', { usage: 'known', verified_on: '2026-12-10' });
      await post(`/api/clubs/${id}/change`, { fields: { usage: 'lapsed' } });
      expect(edits(id)).toEqual([{ at: NOW.toISOString(), what: 'changed on the outreach page: timer use known -> lapsed' }]);
      await post(`/api/clubs/${id}/change`, { fields: { verified_on: '2026-12-20' } });
      expect(edits(id).map((item) => item.what)).toEqual([
        'changed on the outreach page: timer use known -> lapsed',
        'changed on the outreach page: last looked at 2026-12-10 -> 2026-12-20',
      ]);
    });

    it('is one entry for each field when both change in one save, and none for one that did not', async () => {
      const id = coldClub(db, 'Riverbend Speakers', { usage: 'known', verified_on: '2026-12-10' });
      await post(`/api/clubs/${id}/change`, { fields: { usage: 'active', verified_on: '2026-12-21', notes: 'x' } });
      expect(edits(id)).toHaveLength(2);
      await post(`/api/clubs/${id}/change`, { fields: { usage: 'active', verified_on: '2026-12-21' } });
      await post(`/api/clubs/${id}/change`, { fields: { notes: 'y' } });
      expect(edits(id)).toHaveLength(2);
    });

    it('records a cleared value as a change', async () => {
      const id = coldClub(db, 'Riverbend Speakers', { usage: 'known', verified_on: '2026-12-10' });
      await post(`/api/clubs/${id}/change`, { fields: { usage: '', verified_on: '' } });
      expect(getClub(db, id)).toMatchObject({ usage: 'unknown', verified_on: null });
      expect(edits(id).map((item) => item.what)).toEqual([
        'changed on the outreach page: timer use known -> unknown',
        'changed on the outreach page: last looked at 2026-12-10 -> (empty)',
      ]);
    });

    it('is not written when the save is refused, and the field change is not either', async () => {
      const id = coldClub(db, 'Riverbend Speakers', { usage: 'known', verified_on: '2026-12-10' });
      expect((await post(`/api/clubs/${id}/change`, { fields: { usage: 'lapsed', verified_on: 'not a date' } })).status).toBe(400);
      expect((await post(`/api/clubs/${id}/change`, { fields: { usage: 'lapsed', website: 'javascript:alert(1)' } })).status).toBe(400);
      expect((await post(`/api/clubs/${id}/change`, { fields: { usage: 'on the moon' } })).status).toBe(400);
      expect(getClub(db, id)).toMatchObject({ usage: 'known', verified_on: '2026-12-10' });
      expect(edits(id)).toEqual([]);
    });

    it('is no contact, message, reply or evidence, and shows in the page\'s history', async () => {
      const id = coldClub(db, 'Riverbend Speakers', { usage: 'known', verified_on: '2026-12-10' });
      const before = { messages: count('messages'), outcomes: count('outcomes'), evidence: listEvidence(db, id).length };
      await post(`/api/clubs/${id}/change`, { fields: { usage: 'lapsed', verified_on: '2026-12-21' } });
      expect({ messages: count('messages'), outcomes: count('outcomes'), evidence: listEvidence(db, id).length }).toEqual(before);
      expect(getClub(db, id)).toMatchObject({ last_outreach_at: null, last_reply_at: null, status: 'lapsed' });
      expect(lastWrittenTo(db, id)).toBeNull();
      const { history, problems } = await get(`/api/clubs/${id}`);
      expect(history.map((item) => item.what)).toContain('changed on the outreach page: timer use known -> lapsed');
      expect(problems.join(' ')).not.toMatch(/hand|edit/);
    });
  });

  it('records a visit and an answer, on the day they happened', async () => {
    const id = coldClub(db, 'Riverbend Speakers');
    await post(`/api/clubs/${id}/event`, { what: 'visit', note: 'Sat in as a guest', on: '2026-12-15' });
    expect(getClub(db, id).status).toBe('contacted');
    await post(`/api/clubs/${id}/event`, { what: 'replied', note: 'Want a demo', on: '2026-12-17' });
    expect(getClub(db, id).status).toBe('replied');
    const { history } = await get(`/api/clubs/${id}`);
    expect(history.map(({ at }) => at.slice(0, 10))).toEqual(['2026-12-15', '2026-12-17']);
  });

  describe('takes an answer that is written down the next day', () => {
    afterEach(() => vi.unstubAllEnvs());

    it.each([
      ['in the morning', '2026-12-22T15:00:00Z', '2026-12-22'],
      ['in the evening, when it is tomorrow in UTC', '2026-12-22T01:00:00Z', '2026-12-21'],
    ])('as one to the message sent %s of the day it is dated', async (_, sentAt, on) => {
      vi.stubEnv('TZ', 'America/Toronto');
      const id = coldClub(db, 'Riverbend Speakers');
      const now = new Date(sentAt);
      createCampaign(db, { id: 'pilot', kind: 'cold', steps: [STEPS[1]] }, now);
      pickClub(db, 'pilot', id, { hook: HOOK }, now);
      approveDrafts(db, 'pilot', { shown: draftsToReview(db, 'pilot', now), by: 'Sam' }, now);
      markSent(db, dueMessages(db, 'pilot', now).ready[0].id, now);
      expect(lastWrittenTo(db, id).answered).toBe(false);
      clock = daysAgo(-1, now);
      expect((await post(`/api/clubs/${id}/event`, { what: 'replied', note: 'Want a demo', on })).status).toBe(200);
      expect(lastWrittenTo(db, id)).toEqual({ at: now.toISOString(), answered: true });
    });
  });

  it('pauses cold messages for a spam report found today, also when it is dated before the last resume', async () => {
    createCampaign(db, { id: 'pilot', kind: 'cold', steps: [STEPS[1]] }, NOW);
    const clubs = ['One', 'Two', 'Three'].map((name) => coldClub(db, `${name} Speakers`));
    clubs.forEach((club) => pickClub(db, 'pilot', club, { hook: HOOK }, NOW));
    approveDrafts(db, 'pilot', { shown: draftsToReview(db, 'pilot', NOW), by: 'Sam' }, NOW);
    for (const { id } of dueMessages(db, 'pilot', NOW).ready.slice(0, 2)) markSent(db, id, NOW);
    expect((await post(`/api/clubs/${clubs[0]}/event`, { what: 'complained', on: '2026-12-22' })).paused).toBe('1 marked as spam');
    resumeCold(db, 'fixed the wording', daysAgo(-1));
    expect(coldPause(db)).toBeNull();

    clock = daysAgo(-2);
    expect((await post(`/api/clubs/${clubs[1]}/event`, { what: 'complained', note: 'in the evening', on: '2026-12-23' })).paused).toBe('1 marked as spam');
    expect(dueMessages(db, 'pilot', clock)).toMatchObject({ ready: [], stopped: expect.stringContaining('paused') });
    expect((await get(`/api/clubs/${clubs[1]}`)).history.at(-1)).toEqual({ at: '2026-12-23T12:00:00.000Z', what: 'complained: in the evening' });
    expect(getClub(db, clubs[1]).do_not_contact_on).toBe('2026-12-23');
  });

  it('refuses an event with no words, no day, or a day to come', async () => {
    const id = coldClub(db, 'Riverbend Speakers');
    for (const event of [
      { what: 'visit', note: ' ', on: '2026-12-15' }, { what: 'visit', note: 'Sat in', on: '' }, { what: 'visit', note: 'Sat in', on: '2026-12-23' },
      { what: 'sang to them', note: 'Loudly', on: '2026-12-15' },
    ]) expect((await post(`/api/clubs/${id}/event`, event)).status).toBe(400);
    expect((await get(`/api/clubs/${id}`)).history).toEqual([]);
  });

  it('adds an address that still has to be cleared', async () => {
    const id = coldClub(db, 'Riverbend Speakers');
    expect((await post(`/api/clubs/${id}/contact`, { kind: 'officer_role', address: 'vpe@riverbend.example', source: 'https://riverbend.example/team' })).status).toBe(200);
    const added = listContacts(db, id).find(({ address }) => address === 'vpe@riverbend.example');
    expect(added.basis).toBe('unknown');
  });

  it('leaves a club alone for good, with the reason', async () => {
    const id = coldClub(db, 'Riverbend Speakers');
    expect((await post(`/api/clubs/${id}/stop`, { note: '' })).status).toBe(400);
    expect((await post(`/api/clubs/${id}/stop`, { note: 'Told us no at the contest' })).status).toBe(200);
    expect(getClub(db, id).status).toBe('do_not_contact');
    expect(suppressedAddresses(db).has('info@riverbend-speakers.example')).toBe(true);
  });

  it('refuses a body that is broken or far too long', async () => {
    expect((await post('/api/clubs', '{')).status).toBe(400);
    expect((await post('/api/clubs', 'null')).status).toBe(400);
    expect((await post('/api/clubs', { fields: { name: 'x'.repeat(70_000) } })).status).toBe(413);
  });
});
