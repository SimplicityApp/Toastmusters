import { describe, it, expect } from 'vitest';
import { parseCsv } from './csv.mjs';
import { importClubs } from './import.mjs';
import { findClub, listClubs, listContacts, listEvidence, mergeClubs, upsertClub } from './ledger.mjs';
import { contactProblems } from './rules.mjs';
import { testLedger } from './test-ledger.mjs';

const OUTREACH_LIST = `segment,priority,club_name,club_number,district,area,city,country,meeting,format,language,contact_email,contact_notes,website,notes
1-existing-user,P0,Harbour Lights Toastmasters,00123456,61,Area G05,Montreal QC,Canada,Tue 7 PM,in-person,Bilingual,,No public email; phone +1 514 555 0100,https://harbour.example/,Confirmed user (survey 2026-08-20).
2-likely-user-kansas,P1,Prairie Speakers,,209,Div D Area 01,Leawood KS,USA,Wed noon,hybrid,English,pat@example.com,Pres. Pat 913-555-0101 per site,https://prairie.example/,In a usage cluster.
4-eu,P2,Nowhere Club,,95,E3,Atlantis,Atlantis,,online,English,,,,
`;
const options = { source: 'list.csv', observedOn: '2026-08-31' };

describe('importClubs', () => {
  it('reads the 2026 outreach list: known users, places, evidence, and no phone numbers', () => {
    const db = testLedger();
    const result = importClubs(db, parseCsv(OUTREACH_LIST), options);
    expect(result).toMatchObject({ created: 2, contacts: 1 });
    expect(result.problems).toEqual([expect.stringContaining('row 4, Nowhere Club: Not a country I know: Atlantis')]);

    const harbour = findClub(db, '#123456');
    expect(harbour).toMatchObject({ status: 'known_user', division: 'G', area: '5', country: 'CA', languages: 'en,fr', format: 'in_person' });
    expect(harbour.notes).not.toMatch(/555/);
    expect(listEvidence(db, harbour.id).map((item) => [item.kind, item.observed_on])).toEqual(expect.arrayContaining([['survey', '2026-08-20']]));
  });

  it('treats anonymous use in an area as no proof about a club', () => {
    const db = testLedger();
    importClubs(db, parseCsv(OUTREACH_LIST), options);
    const prairie = findClub(db, 'Prairie Speakers');
    expect(prairie.usage).toBe('unknown');
    expect(listEvidence(db, prairie.id).some((item) => /no proof/.test(item.note))).toBe(true);
  });

  it('keeps an address without clearing it for writing, and marks an officer\'s own', () => {
    const db = testLedger();
    importClubs(db, parseCsv(OUTREACH_LIST), options);
    const prairie = findClub(db, 'Prairie Speakers');
    const [contact] = listContacts(db, prairie.id);
    expect(contact).toMatchObject({ address: 'pat@example.com', kind: 'personal', basis: 'unknown' });
    expect(contactProblems(contact, prairie)).toEqual(['nothing is recorded that lets us write to it']);
  });

  it('can run twice without doubling anything', () => {
    const db = testLedger();
    importClubs(db, parseCsv(OUTREACH_LIST), options);
    expect(importClubs(db, parseCsv(OUTREACH_LIST), options)).toMatchObject({ created: 0, updated: 0, unchanged: 2, contacts: 0 });
    expect(listEvidence(db, findClub(db, '#123456').id)).toHaveLength(2);
    // A week later the same list still says nothing new.
    importClubs(db, parseCsv(OUTREACH_LIST), { ...options, observedOn: '2026-09-07' });
    expect(listEvidence(db, findClub(db, '#123456').id)).toHaveLength(2);
  });

  it('files a list under the club a row was merged into, by its old name or its old number', () => {
    const db = testLedger();
    const kept = upsertClub(db, { name: 'River Speakers', city: 'Laval', country: 'CA' }).id;
    const twin = upsertClub(db, { name: 'Les Orateurs', club_number: '900015', city: 'Laval', country: 'CA' }).id;
    mergeClubs(db, twin, kept);
    const list = (number) => parseCsv(`club_name,club_number,city,country,email\nLes Orateurs,${number},Laval,Canada,info@orateurs.example\n`);
    expect(importClubs(db, list(''), options)).toMatchObject({ created: 0, contacts: 1, problems: [] });
    expect(importClubs(db, list('900015'), options)).toMatchObject({ created: 0, contacts: 0, problems: [] });
    expect(listContacts(db, kept).map((contact) => contact.address)).toEqual(['info@orateurs.example']);
    // Another number says it is another club, and the name says it is this one: a person decides.
    expect(importClubs(db, list('900016'), options)).toMatchObject({ created: 0, problems: [expect.stringContaining(`a Les Orateurs was merged into River Speakers (id ${kept}), which is #900015, and this one is #900016`)] });
    expect(listClubs(db)).toHaveLength(1);
    // The same name in another country is another club, as ever.
    expect(importClubs(db, parseCsv('club_name,country\nLes Orateurs,Ghana\n'), options)).toMatchObject({ created: 1 });
  });

  it('reads the club registry: activity, display permission, and no test clubs', () => {
    const db = testLedger();
    const registry = `club_name,club_number,city,country,lat,lon,status,display_status,last_active_on,evidence
Harbour Lights,123456,Montreal,Canada,45.5,-73.57,confirmed_active,not_asked,2026-12-18,in-app club survey 2026-12-17; timer events
Newly Added,,Laval,Canada,,,signed_up,owner_decision,,a stored contact address names the club
Old Friends,,Accra,Ghana,,,historical,unknown,2026-08-01,
Our Test Club,,,,,,test_excluded,,,
`;
    expect(importClubs(db, parseCsv(registry), { ...options, overwrite: true })).toMatchObject({ created: 3, skipped: 1, problems: [] });
    expect(findClub(db, 'Newly Added')).toMatchObject({ status: 'signed_up', display_status: 'not_asked', reference_status: 'unknown' });
    expect(findClub(db, 'Harbour Lights')).toMatchObject({ status: 'active_user', display_status: 'not_asked', reference_status: 'unknown', last_active_on: '2026-12-18' });
    expect(findClub(db, 'Old Friends').status).toBe('lapsed');
    expect(listEvidence(db, findClub(db, 'Harbour Lights').id).map((item) => `${item.observed_on} ${item.kind}: ${item.note}`)).toEqual(
      expect.arrayContaining(['2026-12-17 survey: named their club in the in-app survey', '2026-08-31 other: listed in list.csv: in-app club survey 2026-12-17; timer events'])
    );
  });

  it("takes a guessed match as a guess: nothing about use, and a word when the ledger believed it", () => {
    const db = testLedger();
    const list = (status) => parseCsv(`club_name,club_number,city,country,status,first_used_on,last_active_on,verified_on,evidence
Sunrise Speakers,123457,Laval,Canada,${status},2026-09-01,2026-09-08,2026-12-22,in-app club survey 2026-09-08
`);
    expect(importClubs(db, list('unverified'), options).problems).toEqual([]);
    const { id } = findClub(db, 'Sunrise Speakers');
    expect(findClub(db, 'Sunrise Speakers')).toMatchObject({ status: 'unknown', first_used_on: null, last_active_on: null, verified_on: null });
    expect(listEvidence(db, id).map((item) => item.note)).toEqual(['listed in list.csv, not sure it is this club: in-app club survey 2026-09-08']);

    importClubs(db, list('known_user'), options);
    expect(findClub(db, 'Sunrise Speakers').status).toBe('known_user');
    expect(importClubs(db, list('unverified'), { ...options, overwrite: true }).problems).toEqual([
      `row 2, Sunrise Speakers: the list is no longer sure this is the club, and the ledger still says it uses the timer. If nothing else shows that, run: set ${id} usage=unknown`,
    ]);
  });
});
