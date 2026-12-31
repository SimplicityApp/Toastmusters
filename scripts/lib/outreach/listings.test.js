import { describe, it, expect } from 'vitest';
import { getClub, listClubs, listContacts, listEvidence, upsertClub } from './ledger.mjs';
import { captureListings, listingsIn, readListing, sameClub, townInAddress } from './listings.mjs';
import { NOW, testLedger } from './test-ledger.mjs';

const LAVAL = { latitude: 45.6, longitude: -73.75 };
const listing = (fields = {}) => ({
  title: 'Riverbend Speakers Toastmasters', url: 'https://riverbend.example/', address: '12 Rue Exemple, Laval, Quebec H7N 1A1',
  phone: '+1 450-555-0100', description: 'Ask for Alex, our president.', check_url: 'https://maps.example/riverbend', ...LAVAL, ...fields,
});
const capture = (db, listings, options = {}) => captureListings(db, listings, { observedOn: '2026-12-22', country: 'CA', now: NOW, ...options });

describe('listingsIn', () => {
  it('reads a Google search and an OpenStreetMap one', () => {
    expect(listingsIn({ businesses: [listing()] })).toHaveLength(1);
    const [node, way] = listingsIn({
      elements: [
        { type: 'node', id: 7, lat: 1.5, lon: 110.4, tags: { name: 'River Speakers', website: 'https://river.example', 'addr:city': 'Kuching' } },
        { type: 'way', id: 8, center: { lat: 2, lon: 3 }, tags: { name: 'Hall Speakers' } },
      ],
    });
    expect(node).toMatchObject({ title: 'River Speakers', url: 'https://river.example', town: { city: 'Kuching' }, latitude: 1.5, check_url: 'https://www.openstreetmap.org/node/7' });
    expect(way).toMatchObject({ latitude: 2, longitude: 3 });
  });

  it('says so when the file is something else', () => {
    expect(() => listingsIn({ clubs: [] })).toThrow('not a saved map search');
  });
});

describe('townInAddress', () => {
  it.each([
    ['1 Main St, San Jose, CA 95134', { city: 'San Jose', region: 'CA', country: 'US' }],
    ['12 Rue Exemple, Montreal, Quebec H3T 2A7, Canada', { city: 'Montreal', region: 'Quebec', country: 'CA' }],
    ['4th Block, Bengaluru, Karnataka 560102, India', { city: 'Bengaluru', region: 'Karnataka', country: 'IN' }],
    ['Laval, QC H7N 1A1', { city: 'Laval', region: 'QC', country: 'CA' }],
    ['Marktplatz 1, 40213 Düsseldorf', {}],
    [undefined, {}],
  ])('%s', (address, town) => {
    expect(townInAddress(address)).toEqual(town);
  });
});

describe('readListing', () => {
  it('keeps which club it is and where, and no phone, street or description', () => {
    const read = readListing(listing());
    expect(read.club).toMatchObject({ name: 'Riverbend Speakers Toastmasters', city: 'Laval', region: 'Quebec', country: 'CA', website: 'https://riverbend.example/' });
    expect(JSON.stringify(read)).not.toMatch(/555|Rue Exemple|Alex/);
  });

  it.each([
    [{ url: 'https://www.toastmasters.org/Find-a-Club/00900015-riverbend-speakers' }, '900015'],
    [{ url: 'http://900015.toastmastersclubs.org/' }, '900015'],
    [{ title: 'Riverbend Speakers Toastmasters Club #900015' }, '900015'],
    [{ title: 'Toastmasters 101 Speakers' }, null],
  ])('finds the club number in %j', (fields, number) => {
    expect(readListing(listing(fields)).club.club_number).toBe(number);
  });

  it('keeps no link to the directory, and no tag that says who sent the visitor', () => {
    expect(readListing(listing({ url: 'https://www.toastmasters.org/Find-a-Club/00900015-riverbend' })).club.website).toBeNull();
    expect(readListing(listing({ url: 'https://riverbend.example/?utm_source=gmb&page=2#top' })).club.website).toBe('https://riverbend.example/?page=2');
  });

  it('names a club once, from its title or else from its link', () => {
    expect(readListing(listing({ title: 'River Speakers | Les Orateurs' })).club.name).toBe('River Speakers');
    expect(readListing(listing({ title: 'Toastmasters | River Speakers' })).club.name).toBe('Toastmasters | River Speakers');
    expect(readListing(listing({ title: 'Toastmasters International', url: 'https://www.toastmasters.org/Find-a-Club/00900015--river-speakers' })).club.name).toBe('River Speakers');
  });

  it.each([
    [{ title: 'CLOSED: River Speakers' }, 'closed'],
    [{ description: 'This club no longer meets.' }, 'closed'],
    [{ title: 'Toastmasters Club' }, 'no name of its own'],
    [{ title: 'Toastmasters District 900' }, 'a district'],
    [{ title: 'District 900 Speaking and Leadership', url: 'https://d900.example/' }, 'a district'],
  ])('leaves out %j', (fields, why) => {
    expect(readListing(listing(fields)).skip).toContain(why);
  });

  it('takes a club with a district in its name for a club', () => {
    expect(readListing(listing({ title: 'District 1 Trail Blazers' })).club.name).toBe('District 1 Trail Blazers');
  });
});

describe('sameClub', () => {
  const ledger = (fields) => ({ id: 1, name: 'Riverbend Speaker', city: 'Laval QC', region: null, country: 'CA', lat: null, lon: null, club_number: null, website: null, ...fields });
  const found = (theirs, ours = {}) => {
    const { same, maybe } = sameClub([ledger(theirs)], readListing(listing(ours)).club);
    return same ? 'same' : maybe ? 'maybe' : 'new';
  };

  it.each([
    ['the same name in the same town, each spelled its way', {}, {}, 'same'],
    ['the same name a few streets away', { city: null, lat: 45.61, lon: -73.7 }, {}, 'same'],
    ['the same name on another continent', { country: 'US', city: 'Springfield' }, {}, 'new'],
    ['the same name in another province', { city: 'Vancouver BC' }, {}, 'new'],
    ['the same name, and nobody knows where', { city: null }, {}, 'maybe'],
    ['a longer name in the same town', { name: 'Riverbend Evening Speakers' }, { title: 'Riverbend Evening' }, 'maybe'],
    ['the same site under half the name', { name: 'Riverbend', website: 'http://www.riverbend.example' }, {}, 'same'],
    ['the same site under another name', { name: 'Harbour Lights', website: 'http://www.riverbend.example' }, {}, 'maybe'],
    ['the same number', { club_number: '900015', city: null }, { title: 'Riverbend Speakers #900015' }, 'same'],
    ['the same number under another name', { name: 'Harbour Lights', club_number: '900015' }, { title: 'Riverbend Speakers #900015' }, 'maybe'],
    ['the same name with another number', { club_number: '900016' }, { title: 'Riverbend Speakers #900015' }, 'new'],
    ['another club in the same town', { name: 'Harbour Lights' }, {}, 'new'],
    ['two clubs named after their town alone', { name: 'Laval Toastmasters' }, { title: 'Club Toastmasters de Laval' }, 'maybe'],
    ['one site, two clubs named after their two towns', { name: 'Gatineau Toastmasters', city: 'Gatineau', website: 'http://www.riverbend.example' }, { title: 'Laval Toastmasters' }, 'maybe'],
    ['two addresses that are no web address', { name: 'Harbour Lights', city: 'Gatineau', website: 'ask Ro' }, { url: null }, 'new'],
  ])('%s', (_, theirs, ours, expected) => {
    expect(found(theirs, ours)).toBe(expected);
  });

  it('does not know a club by a site that lists several', () => {
    const website = 'https://clubs.example/';
    const listed = [ledger({ name: 'Harbour Lights', city: 'Gatineau', website }), ledger({ id: 2, name: 'Hilltop', city: 'Brossard', website })];
    expect(sameClub(listed, { name: 'Lakeside', city: 'Laval', country: 'CA', website })).toEqual({});
  });
});

describe('captureListings', () => {
  it('adds new clubs, fills in the ones we have, and says what it left out', () => {
    const db = testLedger();
    const { id } = upsertClub(db, { name: 'Riverbend Speaker', city: 'Laval QC', country: 'CA', website: 'https://old.example/' }, { now: NOW });
    const result = capture(db, [
      listing(),
      listing({ title: 'Hilltop Speakers', url: 'https://hilltop.example/' }),
      listing({ title: 'Toastmasters', url: null }),
      listing({ title: 'Harbour Lights', url: 'https://hilltop.example/' }),
    ]);
    expect(result).toMatchObject({ created: 1, updated: 1, unchanged: 0, problems: [] });
    expect(result.skipped).toEqual(['Toastmasters: the listing gives no name of its own']);
    expect(result.unsure).toEqual([expect.stringMatching(/^Harbour Lights \(Laval\) may be Hilltop Speakers \(id \d+\): both have the same website$/)]);
    // What the ledger knew stays; what it lacked is filled.
    expect(getClub(db, id)).toMatchObject({ name: 'Riverbend Speaker', website: 'https://old.example/', lat: 45.6, lon: -73.75, verified_on: null });
    expect(listContacts(db, id)).toEqual([]);
    expect(listEvidence(db, id)).toMatchObject([{ kind: 'public_listing', note: 'on the map as "Riverbend Speakers Toastmasters"', source_url: 'https://maps.example/riverbend', observed_on: '2026-12-22' }]);
  });

  it('changes nothing when the same search is read again', () => {
    const db = testLedger();
    const search = [listing(), listing({ title: 'Hilltop Speakers', url: 'https://hilltop.example/' })];
    capture(db, search);
    expect(capture(db, search, { observedOn: '2026-12-29' })).toMatchObject({ created: 0, updated: 0, unchanged: 2, unsure: [] });
    expect(listClubs(db)).toHaveLength(2);
    expect(listEvidence(db, listClubs(db)[0].id)).toHaveLength(1);
  });

  it('does not take an unknown country for no country', () => {
    expect(() => capture(testLedger(), [listing()], { country: 'Atlantis' })).toThrow('Not a country I know');
  });
});
