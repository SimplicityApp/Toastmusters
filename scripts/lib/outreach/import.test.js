import { describe, it, expect } from 'vitest';
import { parseCsv } from './csv.mjs';
import { importClubs } from './import.mjs';
import { findClub, listContacts, listEvidence } from './ledger.mjs';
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
  });

  it('reads the club registry: activity, display permission, and no test clubs', () => {
    const db = testLedger();
    const registry = `club_name,club_number,city,country,lat,lon,status,display_status,last_active_on,evidence
Harbour Lights,123456,Montreal,Canada,45.5,-73.57,confirmed_active,not_asked,2026-12-18,in-app club survey 2026-12-17; timer events
Old Friends,,Accra,Ghana,,,historical,unknown,2026-08-01,
Our Test Club,,,,,,test_excluded,,,
`;
    expect(importClubs(db, parseCsv(registry), { ...options, overwrite: true })).toMatchObject({ created: 2, skipped: 1 });
    expect(findClub(db, 'Harbour Lights')).toMatchObject({ status: 'active_user', display_status: 'not_asked', reference_status: 'unknown', last_active_on: '2026-12-18' });
    expect(findClub(db, 'Old Friends').status).toBe('lapsed');
    expect(listEvidence(db, findClub(db, 'Harbour Lights').id).map((item) => `${item.observed_on} ${item.kind}: ${item.note}`)).toEqual(
      expect.arrayContaining(['2026-12-17 survey: named their club in the in-app survey', '2026-08-31 other: listed in list.csv: in-app club survey 2026-12-17; timer events'])
    );
  });
});
