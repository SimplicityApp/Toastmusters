import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
  approveDrafts, campaignReport, closeCampaign, coldPause, coldRoom, createCampaign, draftsToReview, dueMessages, editMessage, getCampaign,
  logTouch, markSent, pickClub, purgeOldContacts, recordOutcome, recordStop, resumeCold, senderProblems, unpickClub,
} from './campaigns.mjs';
import { addContact, getClub, getSetting, listContacts, mergeClubs, setBasis, setSetting, suppress, suppressedAddresses, updateClub, upsertClub } from './ledger.mjs';
import { LIMITS } from './rules.mjs';
import { HOOK, NOW, STEPS, coldClub, dateOf, daysAgo, referenceClub, testLedger } from './test-ledger.mjs';

const inDays = (days) => daysAgo(-days);

/** A ledger with an open cold campaign from an approved reference club. */
function coldCampaign(id = 'pilot') {
  const db = testLedger();
  const reference = referenceClub(db);
  createCampaign(db, { id, kind: 'cold', steps: STEPS, referenceClubId: reference }, NOW);
  return db;
}

const pick = (db, clubId, campaign = 'pilot', now = NOW) => pickClub(db, campaign, clubId, { hook: HOOK }, now);
const approveAll = (db, campaign = 'pilot', now = NOW) =>
  approveDrafts(db, campaign, { shown: draftsToReview(db, campaign, now), by: 'Sam' }, now);

/** Pick, approve and send the first message to a club; returns its message ids. */
function send(db, clubId, campaign = 'pilot', now = NOW) {
  const ids = pick(db, clubId, campaign, now);
  approveDrafts(db, campaign, { shown: draftsToReview(db, campaign, now).filter((draft) => ids.includes(draft.id)), by: 'Sam' }, now);
  markSent(db, ids[0], now);
  return ids;
}

describe('createCampaign', () => {
  it('names a reference club only with its permission to be named', () => {
    const db = testLedger();
    const asked = referenceClub(db, { name: 'Shown On The Globe', reference_status: 'not_asked', display_status: 'approved' });
    expect(() => createCampaign(db, { id: 'pilot', kind: 'cold', steps: STEPS, referenceClubId: asked })).toThrow('has not agreed to be named');
    expect(() => createCampaign(db, { id: 'pilot', kind: 'cold', steps: STEPS })).toThrow('this campaign has none');
    // The same club may still anchor a campaign that keeps its name out.
    expect(createCampaign(db, { id: 'pilot', kind: 'cold', steps: [STEPS[1]], referenceClubId: asked }).steps).toHaveLength(1);
  });

  it('says "uses the timer" of no club that stopped, then or later', () => {
    const db = testLedger();
    const stopped = referenceClub(db, { name: 'Old Friends', usage: 'lapsed' });
    expect(() => createCampaign(db, { id: 'pilot', kind: 'cold', steps: STEPS, referenceClubId: stopped })).toThrow('Old Friends has stopped');
    const open = coldCampaign();
    pick(open, coldClub(open, 'River Speakers'));
    updateClub(open, getCampaign(open, 'pilot').reference_club_id, { usage: 'lapsed' });
    expect(draftsToReview(open, 'pilot', NOW)[0].problems).toEqual([expect.stringContaining('it has stopped')]);
  });

  it('writes a town as people do, not as a list had it', () => {
    const db = testLedger();
    const steps = [{ subject: 'Timing', body: '{reference} in {reference_place}, and you in {city}.' }];
    createCampaign(db, { id: 'pilot', kind: 'cold', steps, referenceClubId: referenceClub(db, { city: 'Montreal QC (online)' }) }, NOW);
    pick(db, coldClub(db, 'River Speakers', { city: 'Laval QC' }));
    expect(draftsToReview(db, 'pilot', NOW)[0].body).toContain('Harbour Lights Toastmasters in Montreal, QC, and you in Laval.');
  });

  it('keeps sequences short and ids fit for a link', () => {
    const db = testLedger();
    const steps = Array(LIMITS.maxSteps + 1).fill(STEPS[1]);
    expect(() => createCampaign(db, { id: 'pilot', kind: 'cold', steps })).toThrow('1 to 3 messages');
    expect(() => createCampaign(db, { id: 'Pilot One', kind: 'cold', steps: [STEPS[1]] })).toThrow('campaign id');
    createCampaign(db, { id: 'once', kind: 'cold', steps: [STEPS[1]] });
    expect(() => createCampaign(db, { id: 'once', kind: 'cold', steps: [STEPS[1]] })).toThrow('already a campaign "once"');
    expect(() => createCampaign(db, { id: 'x'.repeat(40), kind: 'cold', steps: [STEPS[1]] })).toThrow('campaign id');
  });
});

describe('the sender', () => {
  it('must say who it is, and never sends cold mail from the product domain', () => {
    const db = coldCampaign();
    const club = coldClub(db, 'River Speakers');
    for (const address of ['hello@mail.toastmusters.com', 'hello@Toastmusters.com']) {
      setSetting(db, 'sender_address', address);
      setSetting(db, 'cold_sender_address', address);
      expect(() => pick(db, club)).toThrow("cold messages can't come from");
      expect(senderProblems(db, 'warm')).toEqual([]);
    }
    setSetting(db, 'sender_address', 'Sam <sam@toastmusters.com>');
    expect(senderProblems(db, 'warm')).toEqual([expect.stringContaining('must be an address alone')]);
    setSetting(db, 'sender_address', 'sam@example.com');
    db.prepare("DELETE FROM settings WHERE name = 'postal_address'").run();
    expect(senderProblems(db, 'warm')).toEqual([expect.stringContaining('postal_address is missing')]);
  });

  it('has one address for cold messages and another for clubs that know us', () => {
    const db = coldCampaign();
    createCampaign(db, { id: 'friends', kind: 'warm', steps: [STEPS[1]] }, NOW);
    setSetting(db, 'sender_address', 'hello@toastmusters.com');
    const friend = referenceClub(db, { name: 'Our Friends' });
    setBasis(db, addContact(db, friend, { kind: 'club_inbox', address: 'us@friends.example', source: 'they wrote' }, NOW).id, { basis: 'express', note: 'asked for news', on: dateOf(NOW) });
    const [warmId] = pick(db, friend, 'friends');
    const [coldId] = pick(db, coldClub(db, 'River Speakers'));
    editMessage(db, warmId, { body: 'Other words.' });
    editMessage(db, coldId, { body: 'Other words.' });
    const [warm] = draftsToReview(db, 'friends', NOW);
    const [cold] = draftsToReview(db, 'pilot', NOW);
    expect(warm).toMatchObject({ body: expect.stringContaining(', hello@toastmusters.com\n'), problems: [] });
    expect(cold).toMatchObject({ body: expect.stringContaining(', sam@outreach.example\n'), problems: [] });

    // A missing cold address is asked for, never filled in with the warm one.
    db.prepare("DELETE FROM settings WHERE name = 'cold_sender_address'").run();
    expect(senderProblems(db, 'warm')).toEqual([]);
    expect(senderProblems(db, 'cold')).toEqual([expect.stringContaining('cold_sender_address is missing')]);
  });
});

describe('pickClub', () => {
  it('writes every message, says who it is from, why them and how to stop', () => {
    const db = coldCampaign();
    pick(db, coldClub(db, 'River Speakers'));
    const [first, second] = draftsToReview(db, 'pilot', NOW);
    expect(first).toMatchObject({ step: 1, status: 'draft', address: 'info@river-speakers.example', problems: [] });
    expect(first.body).toContain(HOOK);
    expect(first.body).toContain('Harbour Lights Toastmasters uses the timer.');
    expect(first.body).toContain('https://www.toastmusters.com/?source=outreach_pilot');
    expect(second.step).toBe(2);
    for (const { body } of [first, second]) {
      expect(body).toContain('Sam Sender, Example Inc., 1 Main St, Montreal QC H1H 1H1, Canada, sam@outreach.example');
      expect(body).toContain('not affiliated with or endorsed by Toastmasters International');
      expect(body).toContain('Your club publishes this address at https://river-speakers.example/contact.');
      expect(body).toContain('Reply "stop"');
    }
  });

  it('wants a real reason to write', () => {
    const db = coldCampaign();
    const club = coldClub(db, 'River Speakers');
    expect(() => pickClub(db, 'pilot', club, { hook: 'Hi' }, NOW)).toThrow('Write a hook');
    pick(db, club);
    expect(() => pick(db, club)).toThrow('already in pilot');
  });

  it('refuses a club with no address it may use, one that uses the timer, one nobody checked', () => {
    const db = coldCampaign();
    expect(() => pick(db, coldClub(db, 'No Basis', {}, { basis: null }))).toThrow('nothing is recorded that lets us write to it');
    expect(() => pick(db, coldClub(db, 'In Germany', { country: 'DE' }))).toThrow('in DE a published address is not enough');
    expect(() => pick(db, coldClub(db, 'Users Already', { usage: 'known' }))).toThrow('already uses the timer');
    expect(() => pick(db, coldClub(db, 'Just Added', { usage: 'signed_up' }))).toThrow('someone from it added the timer');
    expect(() => pick(db, coldClub(db, 'Not Checked', { verified_on: null }))).toThrow('nobody has checked');
    expect(draftsToReview(db, 'pilot', NOW)).toEqual([]);
  });

  it('refuses a club when any of its addresses asked to stop', () => {
    const db = coldCampaign();
    const club = coldClub(db, 'River Speakers');
    addContact(db, club, { kind: 'personal', address: 'pat@example.com', source: 'given' }, NOW);
    db.prepare("INSERT INTO suppressions (address, reason, created_at) VALUES ('pat@example.com', 'asked', ?)").run(NOW.toISOString());
    expect(() => pick(db, club)).toThrow('another address of this club');
  });

  it('leaves an address that bounced alone, and not the rest of the club', () => {
    const db = coldCampaign();
    const club = coldClub(db, 'River Speakers');
    addContact(db, club, { kind: 'club_inbox', address: 'old@river.example', source: 'given' }, NOW);
    suppress(db, 'old@river.example', { reason: 'bounced' }, NOW);
    expect(pick(db, club)).toHaveLength(2);
  });

  it('writes once to one inbox, however many clubs have it', () => {
    const db = coldCampaign();
    const [a, b] = ['River Speakers', 'Hill Speakers'].map((name) => coldClub(db, name));
    for (const id of [a, b]) {
      const { id: contact } = addContact(db, id, { kind: 'club_inbox', address: 'both@example.org', source: 'https://both.example/contact' }, NOW);
      setBasis(db, contact, { basis: 'published', note: 'on the page', on: dateOf(NOW) });
    }
    send(db, a);
    expect(() => pick(db, b)).toThrow('River Speakers, which has the same address, is in this campaign too');
    createCampaign(db, { id: 'later', kind: 'cold', steps: [STEPS[1]] }, NOW);
    expect(() => pick(db, b, 'later', inDays(20))).toThrow('less than 180 days ago');
  });

  it("keeps clubs that don't know us out of a warm campaign", () => {
    const db = testLedger();
    createCampaign(db, { id: 'friends', kind: 'warm', steps: [STEPS[1]] }, NOW);
    expect(() => pick(db, coldClub(db, 'River Speakers'), 'friends')).toThrow('belongs in a cold campaign');
  });

  it('can be undone until something is sent', () => {
    const db = coldCampaign();
    const club = coldClub(db, 'River Speakers');
    pick(db, club);
    unpickClub(db, 'pilot', club);
    expect(draftsToReview(db, 'pilot', NOW)).toEqual([]);
    send(db, club);
    expect(() => unpickClub(db, 'pilot', club)).toThrow('already been written to');
  });
});

describe('approval', () => {
  it('covers the exact words and address, and an edit takes it back', () => {
    const db = coldCampaign();
    const ids = pick(db, coldClub(db, 'River Speakers'));
    expect(dueMessages(db, 'pilot', NOW).ready).toEqual([]);
    approveAll(db);
    expect(dueMessages(db, 'pilot', NOW).ready.map((message) => message.id)).toEqual([ids[0]]);

    editMessage(db, ids[0], { subject: 'Another subject' });
    expect(dueMessages(db, 'pilot', NOW).ready).toEqual([]);
    approveAll(db);
    // Changed behind the tool's back: the hash no longer matches.
    db.prepare("UPDATE messages SET body = body || ' PS' WHERE id = ?").run(ids[0]);
    expect(dueMessages(db, 'pilot', NOW).waiting[0].why).toContain('it changed after it was approved');
    db.prepare('UPDATE messages SET body = substr(body, 1, length(body) - 3) WHERE id = ?').run(ids[0]);
    expect(dueMessages(db, 'pilot', NOW).ready).toHaveLength(1);
    db.prepare("UPDATE contacts SET address = 'other@river-speakers.example'").run();
    expect(dueMessages(db, 'pilot', NOW).ready).toEqual([]);
  });

  it('is all or nothing, and names its approver', () => {
    const db = coldCampaign();
    pick(db, coldClub(db, 'River Speakers'));
    const [good] = draftsToReview(db, 'pilot', NOW);
    const bad = pick(db, coldClub(db, 'Hill Speakers'));
    editMessage(db, bad[0], { body: 'Recommended by Toastmasters International. {link}' });
    expect(() => approveAll(db)).toThrow(/Hill Speakers: unfilled: \{link\}; "Recommended by Toastmasters"/);
    expect(() => approveDrafts(db, 'pilot', { shown: [good], by: ' ' }, NOW)).toThrow('needs the name');
    expect(dueMessages(db, 'pilot', NOW)).toMatchObject({ ready: [], waiting: [] });
  });

  it('covers only what was shown: a message changed, swapped or added while the person read stops it', () => {
    const db = coldCampaign();
    const [river, hill] = ['River Speakers', 'Hill Speakers'].map((name) => coldClub(db, name));
    const [first] = pick(db, river);
    const shown = draftsToReview(db, 'pilot', NOW);
    const approve = () => approveDrafts(db, 'pilot', { shown, by: 'Sam' }, NOW);
    const { subject } = shown[0];

    editMessage(db, first, { subject: 'Never shown to the owner' });
    expect(approve).toThrow(`Message ${first} changed after it was shown`);
    editMessage(db, first, { subject });
    // The id of a message that was taken out goes to the next one picked.
    unpickClub(db, 'pilot', river);
    expect(pick(db, hill)[0]).toBe(first);
    expect(approve).toThrow('changed after it was shown');
    expect(draftsToReview(db, 'pilot', NOW)).toHaveLength(2);
    unpickClub(db, 'pilot', hill);
    expect(approve).toThrow('not drafts of this campaign any more');

    pick(db, river);
    pick(db, hill);
    expect(approve()).toBe(2);
    expect(draftsToReview(db, 'pilot', NOW).map((draft) => draft.club_name)).toEqual(['Hill Speakers', 'Hill Speakers']);
  });

  it("stops at naming a club that only added the app, as at one that uses it", () => {
    const db = coldCampaign();
    upsertClub(db, { name: 'Newly Added Toastmasters', usage: 'signed_up' });
    const [id] = pick(db, coldClub(db, 'River Speakers'));
    editMessage(db, id, { body: 'Newly Added has it too.' });
    expect(draftsToReview(db, 'pilot', NOW)[0].problems).toEqual(['it seems to name Newly Added Toastmasters, which has not agreed to be named']);
  });

  it('stops at a club that uses the timer and never agreed to be named', () => {
    const db = coldCampaign();
    upsertClub(db, { name: 'Quiet Users Toastmasters', usage: 'active' });
    const [id] = pick(db, coldClub(db, 'River Speakers'));
    editMessage(db, id, { body: 'Even Quiet Users use it.' });
    expect(draftsToReview(db, 'pilot', NOW)[0].problems).toEqual(['it seems to name Quiet Users Toastmasters, which has not agreed to be named']);
    // A name with "the" or "club" inside it, and one that is only a town.
    upsertClub(db, { name: 'Speak The Truth Toastmasters', usage: 'active' });
    upsertClub(db, { name: 'Montreal Toastmasters', city: 'Montreal', usage: 'active' });
    editMessage(db, id, { body: 'Speak the Truth Toastmasters in Montreal use it.' });
    expect(draftsToReview(db, 'pilot', NOW)[0].problems).toEqual(['it seems to name Speak The Truth Toastmasters, which has not agreed to be named']);
  });

  it('stops at the name such a club had before a merge, and not at the town in it', () => {
    const db = coldCampaign();
    const kept = upsertClub(db, { name: 'Quayside Toastmasters', city: 'Montreal', usage: 'active' }).id;
    for (const name of ['Quiet Users Toastmasters', 'Montreal Toastmasters']) mergeClubs(db, upsertClub(db, { name }).id, kept, NOW);
    const [id] = pick(db, coldClub(db, 'River Speakers'));
    editMessage(db, id, { body: 'Even Quiet Users use it.' });
    expect(draftsToReview(db, 'pilot', NOW)[0].problems).toEqual(['it seems to name Quayside Toastmasters, which has not agreed to be named']);
    editMessage(db, id, { body: 'A club in Montreal uses it.' });
    expect(draftsToReview(db, 'pilot', NOW)[0].problems).toEqual([]);
  });

  it('keeps the lines that say who sends it and how to stop', () => {
    const db = coldCampaign();
    const [id] = pick(db, coldClub(db, 'River Speakers'));
    editMessage(db, id, { body: 'Shorter.' });
    const [draft] = draftsToReview(db, 'pilot', NOW);
    expect(draft.body).toMatch(/^Shorter\.\n\n--\nSam Sender, /);
    expect(draft.problems).toEqual([]);
    db.prepare("UPDATE messages SET body = 'Shorter.' WHERE id = ?").run(id);
    expect(draftsToReview(db, 'pilot', NOW)[0].problems).toEqual([expect.stringContaining('how to stop) are missing')]);
    expect(() => editMessage(db, id, {})).toThrow('new subject, a new body');
  });

  it('ends when the reference club takes its permission back', () => {
    const db = coldCampaign();
    pick(db, coldClub(db, 'River Speakers'));
    approveAll(db);
    updateClub(db, getCampaign(db, 'pilot').reference_club_id, { reference_status: 'declined' });
    expect(dueMessages(db, 'pilot', NOW).waiting[0].why).toContain('the campaign names Harbour Lights Toastmasters, which no longer agrees to be named');
  });
});

describe('a reference club that said yes and then', () => {
  const ends = [
    ['asked to be left alone', (db, id) => recordStop(db, { clubId: id, note: 'leave us out of this' }, NOW)],
    ['closed', (db, id) => updateClub(db, id, { closed_on: '2026-12-22' })],
  ];

  it.each(ends)('%s: is named in no message that was approved before', (why, end) => {
    const db = coldCampaign();
    const { reference_club_id: reference } = getCampaign(db, 'pilot');
    // One campaign names it in its template, the other only in the words written for one club.
    createCampaign(db, { id: 'by-hand', kind: 'cold', steps: [STEPS[1]] }, NOW);
    pick(db, coldClub(db, 'River Speakers'));
    pickClub(db, 'by-hand', coldClub(db, 'Hill Speakers'), { hook: HOOK }, NOW);
    editMessage(db, draftsToReview(db, 'by-hand', NOW)[0].id, { body: 'Harbour Lights uses it every week.' });
    for (const id of ['pilot', 'by-hand']) {
      approveAll(db, id);
      expect(dueMessages(db, id, NOW).ready).toHaveLength(1);
    }

    end(db, reference);
    expect(getClub(db, reference).reference_status).toBe('approved');
    for (const id of ['pilot', 'by-hand']) {
      const { ready, waiting } = dueMessages(db, id, NOW);
      expect(ready).toEqual([]);
      expect(waiting[0].why.join('; ')).toMatch(new RegExp(`names? Harbour Lights Toastmasters, which (has )?${why}`));
    }
    expect(() => markSent(db, 1, NOW)).toThrow(why);
  });

  it.each(ends)('%s: is the reference of no new campaign, named or not', (why, end) => {
    const db = testLedger();
    const reference = referenceClub(db);
    end(db, reference);
    for (const steps of [STEPS, [STEPS[1]]]) {
      expect(() => createCampaign(db, { id: 'pilot', kind: 'cold', steps, referenceClubId: reference }, NOW)).toThrow(new RegExp(`Harbour Lights Toastmasters can't be a reference club: it (has )?${why}`));
    }
  });
});

describe('what may go today', () => {
  it('sends follow-ups in order, a week apart', () => {
    const db = coldCampaign();
    const [, second] = send(db, coldClub(db, 'River Speakers'));
    const due = (days) => dueMessages(db, 'pilot', inDays(days));
    expect(due(6).waiting[0].why).toEqual(['follow-ups wait 7 days']);
    expect(due(7).ready.map((message) => message.id)).toEqual([second]);
  });

  it('stays under the daily and weekly limits, across campaigns', () => {
    const db = coldCampaign();
    createCampaign(db, { id: 'second', kind: 'cold', steps: [STEPS[1]] }, NOW);
    const clubs = Array.from({ length: 7 }, (_, n) => coldClub(db, `Club ${'abcdefg'[n]}x`));
    clubs.slice(0, 4).forEach((club) => send(db, club));
    clubs.slice(4).forEach((club) => pick(db, club, 'second'));
    approveAll(db, 'second');
    const { ready, waiting } = dueMessages(db, 'second', NOW);
    expect(ready).toHaveLength(1);
    expect(waiting.map((message) => message.why)).toEqual(Array(2).fill([expect.stringContaining('limit of 5 cold messages a day')]));
    markSent(db, ready[0].id, NOW);
    expect(coldRoom(db, NOW)).toBe(0);
    expect(() => markSent(db, waiting[0].id, NOW)).toThrow('was not due');
    expect(coldRoom(db, inDays(2))).toBe(LIMITS.coldPerDay);
  });

  it('leaves a club alone for half a year after another campaign or a message by hand', () => {
    const db = coldCampaign();
    const club = coldClub(db, 'River Speakers');
    logTouch(db, club, { channel: 'email', note: 'an older email', at: daysAgo(100) }, NOW);
    expect(() => pick(db, club)).toThrow('less than 180 days ago');
    const visited = coldClub(db, 'Hill Speakers');
    logTouch(db, visited, { channel: 'visit', note: 'guest at their meeting', at: daysAgo(3) }, NOW);
    expect(pick(db, visited)).toHaveLength(2);
  });

  it('checks again at the last moment: a stop since the approval wins', () => {
    const db = coldCampaign();
    const [id] = pick(db, coldClub(db, 'River Speakers'));
    approveAll(db);
    suppress(db, 'info@river-speakers.example', { reason: 'opted_out' }, NOW);
    expect(dueMessages(db, 'pilot', NOW).ready).toEqual([]);
    expect(() => markSent(db, id, NOW)).toThrow('do-not-write list');
  });

  it('sends nothing more once the campaign is closed', () => {
    const db = coldCampaign();
    const club = coldClub(db, 'River Speakers');
    send(db, club);
    expect(closeCampaign(db, 'pilot')).toBe(1);
    expect(dueMessages(db, 'pilot', inDays(8))).toMatchObject({ ready: [], stopped: 'the campaign is closed' });
    expect(() => pick(db, coldClub(db, 'Hill Speakers'))).toThrow('is closed');
  });
});

describe('the wait before a warm message', () => {
  const justBefore = (date) => new Date(date.getTime() - 1);

  /** A ledger with two open warm campaigns: "earlier", and "friends" with two follow-ups. */
  function warmCampaigns() {
    const db = testLedger();
    createCampaign(db, { id: 'earlier', kind: 'warm', steps: [STEPS[1]] }, NOW);
    createCampaign(db, { id: 'friends', kind: 'warm', steps: [STEPS[1], STEPS[1], STEPS[1]] }, NOW);
    return db;
  }

  /** A club that uses the timer and said yes to hearing from us. */
  function friend(db, name = 'Our Friends', { kind = 'club_inbox', address = 'us@friends.example' } = {}) {
    const id = referenceClub(db, { name });
    setBasis(db, addContact(db, id, { kind, address, source: 'they wrote' }, NOW).id, { basis: 'express', note: 'asked for news', on: dateOf(NOW) });
    return id;
  }

  const FORM = { kind: 'form', address: 'https://friends.example/contact' };
  const WAYS = [
    ['in a campaign', {}, (db, club) => send(db, club, 'earlier')],
    ['in a campaign, through their web form', FORM, (db, club) => send(db, club, 'earlier')],
    ['by email, logged by hand weeks later', {}, (db, club) => logTouch(db, club, { channel: 'email', note: 'by hand', at: NOW }, inDays(20))],
    ['through their web form, logged by hand weeks later', FORM, (db, club) => logTouch(db, club, { channel: 'form', note: 'by hand', at: NOW }, inDays(20))],
  ];

  describe.each(WAYS)('after a message %s', (_, contact, write) => {
    it.each([['180 days when the club has not answered', false, 180], ['30 days when it has', true, 30]])('is %s', (__, answered, days) => {
      const db = warmCampaigns();
      const club = friend(db, 'Our Friends', contact);
      write(db, club);
      if (answered) recordOutcome(db, club, { kind: 'replied', at: inDays(2) }, inDays(21));
      expect(() => pick(db, club, 'friends', justBefore(inDays(days)))).toThrow(`written to on 2026-12-22, less than ${days} days ago`);
      expect(send(db, club, 'friends', inDays(days))).toHaveLength(3);
    });
  });

  it.each(['replied', 'referred', 'demo_booked'])('is the short one after the answer "%s"', (kind) => {
    const db = warmCampaigns();
    const club = friend(db);
    send(db, club, 'earlier');
    recordOutcome(db, club, { kind }, inDays(1));
    expect(pick(db, club, 'friends', inDays(30))).toHaveLength(3);
  });

  it.each(['bounced', 'installed', 'first_timer_start', 'activated', 'pro_started'])('stays the long one after "%s", which is no answer', (kind) => {
    const db = warmCampaigns();
    const club = friend(db);
    send(db, club, 'earlier');
    recordOutcome(db, club, { kind, address: kind === 'bounced' ? 'old@friends.example' : null }, inDays(1));
    expect(() => pick(db, club, 'friends', justBefore(inDays(180)))).toThrow('less than 180 days ago, and no answer is recorded since');
    expect(pick(db, club, 'friends', inDays(180))).toHaveLength(3);
  });

  it.each(['complained', 'opted_out', 'declined'])('never ends after "%s", also when the club had answered', (kind) => {
    const db = warmCampaigns();
    const club = friend(db);
    send(db, club, 'earlier');
    recordOutcome(db, club, { kind: 'replied' }, inDays(1));
    recordOutcome(db, club, { kind }, inDays(2));
    for (const days of [31, 181, 400]) expect(() => pick(db, club, 'friends', inDays(days))).toThrow('do-not-write list');
    // With an address nobody stopped, the club itself is still left alone.
    setBasis(db, addContact(db, club, { kind: 'club_inbox', address: 'new@friends.example', source: 'given' }, NOW).id, { basis: 'express', note: 'on a list', on: dateOf(NOW) });
    for (const days of [31, 181, 400]) expect(() => pick(db, club, 'friends', inDays(days))).toThrow(`do not contact (${kind}`);
  });

  it('starts again with every message: an answer to the one before does not count', () => {
    const db = warmCampaigns();
    const club = friend(db);
    send(db, club, 'earlier');
    recordOutcome(db, club, { kind: 'replied' }, inDays(1));
    logTouch(db, club, { channel: 'email', note: 'thanked them', at: inDays(2) }, inDays(2));
    expect(() => pick(db, club, 'friends', inDays(181))).toThrow('written to on 2026-12-24, less than 180 days ago, and no answer is recorded since');
    recordOutcome(db, club, { kind: 'replied' }, inDays(181));
    expect(pick(db, club, 'friends', inDays(181))).toHaveLength(3);
  });

  it('is checked again when a message is approved and when it is sent', () => {
    const db = warmCampaigns();
    const club = friend(db);
    const [id] = pick(db, club, 'friends');
    logTouch(db, club, { channel: 'email', note: 'by hand', at: NOW }, NOW);
    const silence = 'written to on 2026-12-22, less than 180 days ago, and no answer is recorded since';
    expect(() => approveAll(db, 'friends', inDays(31))).toThrow(silence);

    approveAll(db, 'friends', inDays(180));
    for (const now of [inDays(31), justBefore(inDays(180))]) {
      expect(dueMessages(db, 'friends', now)).toMatchObject({ ready: [], waiting: [{ id, why: [silence] }, {}, {}] });
      expect(() => markSent(db, id, now)).toThrow(silence);
    }
    markSent(db, id, inDays(180));
  });

  it('is one for clubs with the same address: an answer from either shortens it, when drafted and when sent', () => {
    const db = warmCampaigns();
    const [river, hill] = ['River Friends', 'Hill Friends'].map((name) => friend(db, name, { address: 'both@friends.example' }));
    const [id] = pick(db, hill, 'friends');
    approveAll(db, 'friends');
    send(db, river, 'earlier');
    expect(() => markSent(db, id, inDays(31))).toThrow('no answer is recorded since');
    unpickClub(db, 'friends', hill);
    expect(() => pick(db, hill, 'friends', inDays(31))).toThrow('no answer is recorded since');

    recordOutcome(db, river, { kind: 'replied' }, inDays(3));
    expect(() => pick(db, hill, 'friends', justBefore(inDays(30)))).toThrow('less than 30 days ago');
    expect(send(db, hill, 'friends', inDays(30))).toHaveLength(3);
  });

  it('starts when a message is sent, not when it was drafted', () => {
    const db = warmCampaigns();
    const [river, hill] = ['River Friends', 'Hill Friends'].map((name) => friend(db, name, { address: 'both@friends.example' }));
    const hours = (count) => new Date(NOW.getTime() + count * 3_600_000);
    const [id] = pick(db, hill, 'earlier');
    approveAll(db, 'earlier');
    // An answer from the other club leaves this message in line, and it goes out after that answer.
    recordOutcome(db, river, { kind: 'replied' }, hours(1));
    markSent(db, id, hours(2));
    expect(() => pick(db, river, 'friends', inDays(31))).toThrow('no answer is recorded since');
  });

  it('does not hold up the follow-ups of a campaign nobody answered yet', () => {
    const db = warmCampaigns();
    const club = friend(db);
    logTouch(db, club, { channel: 'email', note: 'by hand', at: daysAgo(40) }, daysAgo(40));
    recordOutcome(db, club, { kind: 'replied' }, daysAgo(39));
    const [, second, third] = send(db, club, 'friends');
    approveAll(db, 'friends');
    expect(() => markSent(db, second, justBefore(inDays(7)))).toThrow('follow-ups wait 7 days');
    markSent(db, second, inDays(7));
    markSent(db, third, inDays(14));
  });

  it('leaves cold messages as they were: 180 days, answered or not', () => {
    const db = coldCampaign();
    const club = coldClub(db, 'River Speakers', { verified_on: dateOf(inDays(170)) });
    setBasis(db, listContacts(db, club)[0].id, { basis: 'express', note: 'said yes', on: dateOf(NOW) });
    logTouch(db, club, { channel: 'email', note: 'by hand', at: NOW }, NOW);
    recordOutcome(db, club, { kind: 'replied' }, inDays(1));
    expect(() => pick(db, club, 'pilot', justBefore(inDays(180)))).toThrow('message 1: written to on 2026-12-22, less than 180 days ago.');
    expect(pick(db, club, 'pilot', inDays(180))).toHaveLength(2);
  });
});

describe('what came back', () => {
  it('drops the follow-ups at any answer', () => {
    const db = coldCampaign();
    const club = coldClub(db, 'River Speakers');
    send(db, club);
    recordOutcome(db, club, { kind: 'replied', note: 'asks for a demo' }, NOW);
    expect(dueMessages(db, 'pilot', inDays(8))).toMatchObject({ ready: [], waiting: [] });
    expect(getClub(db, club).status).toBe('replied');
  });

  it('honours a stop for good, for the club and the address', () => {
    const db = coldCampaign();
    const club = coldClub(db, 'River Speakers');
    send(db, club);
    expect(recordOutcome(db, club, { kind: 'opted_out' }, NOW)).toEqual({ paused: null });
    expect(getClub(db, club).status).toBe('do_not_contact');
    expect(suppressedAddresses(db)).toEqual(new Map([['info@river-speakers.example', 'opted_out']]));
  });

  it('carries a stop to every club with the same address, also after a message by hand', () => {
    const db = coldCampaign();
    const [a, b] = ['River Speakers', 'Hill Speakers'].map((name) => coldClub(db, name));
    for (const id of [a, b]) addContact(db, id, { kind: 'personal', address: 'pat@example.com', source: 'given' }, NOW);
    logTouch(db, a, { channel: 'email', note: 'by hand', at: daysAgo(3) }, NOW);
    recordOutcome(db, a, { kind: 'opted_out' }, NOW);
    expect(getClub(db, b).status).toBe('do_not_contact');
    expect(suppressedAddresses(db).get('pat@example.com')).toBe('opted_out');
  });

  it('counts a stop that came another way towards the pause', () => {
    const db = coldCampaign();
    const clubs = ['One', 'Two', 'Three'].map((name) => coldClub(db, `${name} Speakers`));
    clubs.forEach((club) => send(db, club));
    recordStop(db, { address: 'info@one-speakers.example', note: 'by phone' }, NOW);
    expect(recordStop(db, { address: 'info@one-speakers.example', note: 'again' }, NOW).paused).toBeNull();
    recordStop(db, { clubId: clubs[1], note: 'told us at a contest' }, NOW);
    expect(recordStop(db, { address: 'info@three-speakers.example', note: 'by reply' }, NOW)).toEqual({ clubs: ['Three Speakers'], paused: '3 asked to stop' });
    expect(clubs.map((club) => getClub(db, club).status)).toEqual(Array(3).fill('do_not_contact'));
  });

  it('wants to know which address bounced when it was not one of ours', () => {
    const db = coldCampaign();
    const club = coldClub(db, 'River Speakers');
    expect(() => recordOutcome(db, club, { kind: 'bounced' }, NOW)).toThrow('Say which address bounced');
    recordOutcome(db, club, { kind: 'bounced', address: 'info@river-speakers.example' }, NOW);
    expect(getClub(db, club).do_not_contact_on).toBeNull();
  });

  it('takes a decline as a stop', () => {
    const db = coldCampaign();
    const club = coldClub(db, 'River Speakers');
    send(db, club);
    recordOutcome(db, club, { kind: 'declined' }, NOW);
    expect(getClub(db, club).do_not_contact_reason).toBe('declined');
    expect(suppressedAddresses(db).get('info@river-speakers.example')).toBe('asked');
  });

  it('pauses all cold campaigns at one spam report, until a person says what changed', () => {
    const db = coldCampaign();
    createCampaign(db, { id: 'second', kind: 'cold', steps: [STEPS[1]] }, NOW);
    createCampaign(db, { id: 'friends', kind: 'warm', steps: [STEPS[1]] }, NOW);
    pick(db, coldClub(db, 'Hill Speakers'), 'second');
    approveAll(db, 'second');
    const friend = referenceClub(db, { name: 'Our Friends' });
    setBasis(db, addContact(db, friend, { kind: 'club_inbox', address: 'us@friends.example', source: 'they wrote' }, NOW).id, { basis: 'express', note: 'asked for news', on: dateOf(NOW) });
    pick(db, friend, 'friends');
    approveAll(db, 'friends');

    const club = coldClub(db, 'River Speakers');
    send(db, club);
    expect(recordOutcome(db, club, { kind: 'complained' }, NOW).paused).toBe('1 marked as spam');
    expect(dueMessages(db, 'second', NOW).stopped).toBe('cold outreach is paused: 1 marked as spam');
    expect(dueMessages(db, 'friends', NOW).ready).toHaveLength(1);

    expect(() => resumeCold(db, '', NOW)).toThrow('Say what was wrong');
    resumeCold(db, 'wrong kind of club, removed the rest', inDays(1));
    expect(coldPause(db)).toBeNull();
    expect(getSetting(db, 'cold_pause_log')).toBe('2026-12-23 1 marked as spam. Resumed: wrong kind of club, removed the rest');
    expect(dueMessages(db, 'second', inDays(1)).ready).toHaveLength(1);
    expect(() => resumeCold(db, 'again', inDays(1))).toThrow('not paused');
  });

  it.each([['complained', 1, '1 marked as spam'], ['bounced', 2, '2 bounced'], ['opted_out', 3, '3 asked to stop']])(
    'pauses at %s written down after a resume, also when it happened before', (kind, times, reason) => {
      const db = coldCampaign();
      const first = coldClub(db, 'River Speakers');
      send(db, first);
      recordOutcome(db, first, { kind: 'complained' }, NOW);
      resumeCold(db, 'fixed the wording', inDays(1));

      const clubs = ['One', 'Two', 'Three'].slice(0, times).map((name) => coldClub(db, `${name} Speakers`));
      clubs.forEach((club) => send(db, club, 'pilot', inDays(1)));
      const results = clubs.map((club) => recordOutcome(db, club, { kind, at: daysAgo(0.5, inDays(1)) }, inDays(2)));
      expect(results.at(-1).paused).toBe(reason);
      expect(dueMessages(db, 'pilot', inDays(2)).stopped).toContain(reason);
      // The day it happened is still what the history says.
      expect(db.prepare('SELECT at, recorded_at FROM outcomes WHERE club_id = ?').get(clubs[0])).toEqual({ at: daysAgo(0.5, inDays(1)).toISOString(), recorded_at: inDays(2).toISOString() });
    }
  );

  it('counts clubs, not messages, and learns who uses the timer now', () => {
    const db = coldCampaign();
    const club = coldClub(db, 'River Speakers');
    send(db, club);
    for (const kind of ['replied', 'replied', 'demo_booked', 'first_timer_start']) recordOutcome(db, club, { kind }, NOW);
    expect(campaignReport(db, 'pilot')).toMatchObject({ clubsWrittenTo: 1, outcomes: { replied: 1, demo_booked: 1, first_timer_start: 1 } });
    expect(getClub(db, club).status).toBe('active_user');
  });
});

describe('purgeOldContacts', () => {
  it('forgets contacts that led nowhere, and keeps the do-not-write list', () => {
    const db = testLedger();
    const silent = coldClub(db, 'Never Answered');
    const answered = coldClub(db, 'Answered');
    recordOutcome(db, answered, { kind: 'replied' }, NOW);
    const stopped = coldClub(db, 'Stopped');
    suppress(db, 'info@stopped.example', { reason: 'opted_out' }, NOW);
    const later = inDays(400);
    const asked = coldClub(db, 'Asked Later');
    setBasis(db, listContacts(db, asked)[0].id, { basis: 'inquiry', note: 'wrote to us', on: dateOf(inDays(390)) });
    expect(purgeOldContacts(db, { now: inDays(300) })).toEqual([]);
    expect(purgeOldContacts(db, { now: later }).map((row) => row.club_name).sort()).toEqual(['Never Answered', 'Stopped']);
    expect(listContacts(db, silent)).toHaveLength(1);
    purgeOldContacts(db, { apply: true, now: later });
    expect(listContacts(db, silent)).toEqual([]);
    expect(listContacts(db, stopped)).toEqual([]);
    expect(listContacts(db, answered)).toHaveLength(1);
    expect(suppressedAddresses(db).has('info@stopped.example')).toBe(true);
  });
});

describe('the templates we ship', () => {
  const templates = JSON.parse(readFileSync(fileURLToPath(new URL('../../outreach/templates.json', import.meta.url)), 'utf8'));

  it('make messages with nothing standing against them', () => {
    const db = testLedger();
    const reference = referenceClub(db);
    createCampaign(db, { id: 'near', referenceClubId: reference, ...templates['nearby-club'] }, NOW);
    pick(db, coldClub(db, 'River Speakers'), 'near');
    expect(draftsToReview(db, 'near', NOW).map((draft) => draft.problems)).toEqual([[], []]);

    const user = upsertClub(db, { name: 'Quiet Users', usage: 'active' }).id;
    setBasis(db, addContact(db, user, { kind: 'club_inbox', address: 'us@quiet.example', source: 'they wrote' }, NOW).id, { basis: 'inquiry', note: 'wrote to us', on: dateOf(NOW) });
    createCampaign(db, { id: 'ask', ...templates['reference-ask'] }, NOW);
    pick(db, user, 'ask');
    expect(draftsToReview(db, 'ask', NOW)[0].problems).toEqual([]);
  });
});

describe('what an outcome says about use', () => {
  it('adding the app is not using it, and says nothing new about a club that does', () => {
    const db = coldCampaign();
    const after = (id, kind) => {
      recordOutcome(db, id, { kind }, NOW);
      return getClub(db, id).usage;
    };
    const fresh = coldClub(db, 'River Speakers');
    expect(after(fresh, 'installed')).toBe('signed_up');
    expect(after(fresh, 'first_timer_start')).toBe('active');
    expect(after(fresh, 'installed')).toBe('active');
    expect(after(coldClub(db, 'Came Back', { usage: 'lapsed' }), 'installed')).toBe('lapsed');
  });
});
