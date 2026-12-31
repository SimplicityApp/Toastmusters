import { describe, it, expect } from 'vitest';
import { addEvidence, doNotContact, getClub, suppress, updateClub, upsertClub } from './ledger.mjs';
import { distanceKm, nearbyClubs, referenceChoices } from './nearby.mjs';
import { createCampaign, pickClub } from './campaigns.mjs';
import { HOOK, NOW, STEPS, coldClub, referenceClub, testLedger } from './test-ledger.mjs';

const near = (db, id) => nearbyClubs(db, getClub(db, id), { now: NOW });
const names = ({ candidates }) => candidates.map((entry) => entry.club.name);

describe('distanceKm', () => {
  it('knows Montreal to Toronto', () => {
    expect(distanceKm({ lat: 45.5, lon: -73.57 }, { lat: 43.65, lon: -79.38 })).toBeCloseTo(504, -1);
  });
});

describe('nearbyClubs', () => {
  it('puts the same area first, and leaves out clubs with no tie at all', () => {
    const db = testLedger();
    const reference = referenceClub(db);
    coldClub(db, 'Same District', { division: 'B', area: '1' });
    coldClub(db, 'Same Area');
    coldClub(db, 'Same Division', { area: '9' });
    coldClub(db, 'Far Away', { district: '95', country: 'DE', city: 'Bonn' });
    const result = near(db, reference);
    expect(names(result)).toEqual(['Same Area', 'Same Division', 'Same District']);
    expect(result.candidates[0].why[0]).toBe('same area (District 61, G5)');
    expect(result.excluded).toEqual([]);
  });

  it('sees one city through the province some lists write after it', () => {
    const db = testLedger();
    const reference = referenceClub(db, { region: 'Quebec' });
    coldClub(db, 'Same City', { city: 'Montreal QC', division: 'B', area: '1' });
    expect(near(db, reference).candidates[0].why[0]).toBe('same city (Montreal QC)');
    expect(near(db, reference).candidates[0].why).toContain('both in English');
  });

  it('uses distance across district lines, when both places are known', () => {
    const db = testLedger();
    const reference = referenceClub(db, { lat: 45.5, lon: -73.57 });
    coldClub(db, 'Across The River', { district: '45', lat: 45.53, lon: -73.52 });
    expect(near(db, reference).candidates[0].why[0]).toBe('5 km away');
  });

  it('never proposes a club that uses the timer, asked to stop, closed or was just written to', () => {
    const db = testLedger();
    const reference = referenceClub(db);
    coldClub(db, 'Users', { usage: 'known' });
    doNotContact(db, coldClub(db, 'Refused'), 'asked us to stop', NOW);
    updateClub(db, coldClub(db, 'Closed'), { closed_on: '2026-10-01' });
    const picked = coldClub(db, 'Already Picked');
    createCampaign(db, { id: 'pilot', kind: 'cold', steps: STEPS, referenceClubId: reference }, NOW);
    pickClub(db, 'pilot', picked, { hook: HOOK }, NOW);
    const { candidates, excluded } = near(db, reference);
    expect(candidates).toEqual([]);
    expect(Object.fromEntries(excluded.map(({ club, reason }) => [club.name, reason]))).toEqual({
      Users: expect.stringContaining('already uses the timer'),
      Refused: expect.stringContaining('do not contact'),
      Closed: expect.stringContaining('closed'),
      'Already Picked': 'already in an open campaign',
    });
  });

  it('offers a visit when there is no address to write to, and says why not', () => {
    const db = testLedger();
    const reference = referenceClub(db, { reference_status: 'not_asked' });
    coldClub(db, 'No Basis', {}, { basis: null });
    const [entry] = near(db, reference).candidates;
    expect(entry.routes).toEqual(['visit online as a guest']);
    expect(entry.mayEmail).toBe(false);
    expect(entry.unsure).toContain('email: nothing is recorded that lets us write to it');
  });

  it('puts an introduction first once the reference club agreed, and email last', () => {
    const db = testLedger();
    const reference = referenceClub(db);
    coldClub(db, 'Reachable');
    expect(near(db, reference).candidates[0].routes).toEqual(['introduction by Harbour Lights Toastmasters', 'visit online as a guest', 'email']);
  });

  it('offers no introduction by a club that asked to be left alone', () => {
    const db = testLedger();
    const reference = referenceClub(db);
    coldClub(db, 'Reachable');
    doNotContact(db, reference, 'asked us to stop', NOW);
    const [entry] = near(db, reference).candidates;
    expect(entry.routes).toEqual(['visit online as a guest', 'email']);
    expect(entry.why).not.toContain('the reference club agreed to be named');
  });

  it('follows a known link to a club that is not near', () => {
    const db = testLedger();
    const reference = referenceClub(db);
    const { id } = upsertClub(db, { name: 'Friends Abroad', district: '59', country: 'FR', meeting: 'Mon' }, { now: NOW });
    addEvidence(db, id, { kind: 'warm_path', note: 'shares a member', relatedClubId: reference, observedOn: '2026-12-01' });
    expect(near(db, reference).candidates[0].why).toContain('known link: shares a member');
  });

  it('counts a stop on the address too', () => {
    const db = testLedger();
    const reference = referenceClub(db);
    coldClub(db, 'Stopped');
    suppress(db, 'info@stopped.example', { reason: 'opted_out' }, NOW);
    expect(near(db, reference).candidates).toEqual([]);
  });

  it('leaves out a club there is no way to reach, even with an introduction', () => {
    const db = testLedger();
    const reference = referenceClub(db);
    upsertClub(db, { name: 'Bare Name', country: 'CA', district: '61' });
    expect(near(db, reference).excluded).toEqual([expect.objectContaining({ reason: 'no public way to reach it' })]);
  });

  it('wants a reference club that uses the timer', () => {
    const db = testLedger();
    expect(() => near(db, coldClub(db, 'Just A Club'))).toThrow('not known to use the timer');
    // Added the app, and no use on record: "they use it" would not be true.
    expect(() => near(db, referenceClub(db, { name: 'Only Signed Up', usage: 'signed_up' }))).toThrow('not known to use the timer');
  });
});

describe('referenceChoices', () => {
  it('puts the club with the most clubs around it first, and leaves out one that stopped', () => {
    const db = testLedger();
    referenceClub(db, { name: 'Alone Abroad', city: 'Bonn', country: 'DE', district: '95' });
    referenceClub(db);
    referenceClub(db, { name: 'Stopped Using It', usage: 'lapsed' });
    referenceClub(db, { name: 'Only Signed Up', usage: 'signed_up' });
    coldClub(db, 'Reachable');
    coldClub(db, 'No Basis', {}, { basis: null });
    expect(referenceChoices(db, { now: NOW }).map(({ club, candidates, mayEmail }) => [club.name, candidates, mayEmail])).toEqual([
      ['Harbour Lights Toastmasters', 2, 1],
      ['Alone Abroad', 0, 0],
    ]);
  });
});
