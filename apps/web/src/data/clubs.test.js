import clubs from './clubs.json';
import { byName, clubListHtml, clubPlace, clubProblems, clubUnit } from './clubs';

const club = (more) => ({
  name: 'Downtown Speakers', number: '1234', city: 'Accra', country: 'Ghana', district: '94', division: 'E', area: '24', lat: 5.6, lon: -0.2,
  status: 'confirmed_active', lastVerified: '2026-12', permission: 'approved', ...more,
});
const without = (field) => { const { [field]: _, ...rest } = club(); return rest; };

it('has a club list that can ship', () => {
  expect(clubProblems(clubs)).toEqual([]);
});

describe('clubProblems', () => {
  it('passes a complete club, with or without the optional fields', () => {
    expect(clubProblems([club()])).toEqual([]);
    expect(clubProblems([club({ region: 'Greater Accra', onlineOnly: true })])).toEqual([]);
  });

  it('passes a club that has only signed up, shown by the owner\'s decision', () => {
    expect(clubProblems([club({ status: 'signed_up', permission: 'owner_decision' })])).toEqual([]);
  });

  it.each(['name', 'number', 'city', 'country', 'district', 'division', 'area', 'lat', 'lon', 'status', 'lastVerified', 'permission'])('needs %s', (field) => {
    expect(clubProblems([without(field)])).toEqual([expect.stringContaining(`"${field}" is missing`)]);
  });

  it.each([
    ['a contact field', { email: 'x' }, '"email" is not a public field'],
    ['a note about the evidence', { notes: 'asked on Tuesday' }, '"notes" is not a public field'],
    ['an email address in the name', { name: 'Speakers (vp@club.org)' }, 'looks like a contact detail'],
    ['a website', { city: 'www.club.org' }, 'looks like a contact detail'],
    ['a bare domain', { name: 'Speakers vpe.toastmost.org' }, 'looks like a contact detail'],
    ['a phone number', { name: 'Speakers 555-123-4567' }, 'looks like a contact detail'],
    ['a phone number with no spaces', { name: 'Speakers 5551234567' }, 'looks like a contact detail'],
    ['a latitude off the globe', { lat: 95.1 }, '"lat" must be a number'],
    ['a longitude off the globe', { lon: -190 }, '"lon" must be a number'],
    ['a coordinate as text', { lat: '5.6' }, '"lat" must be a number'],
    ['a street-level coordinate', { lat: 5.6037 }, '"lat" is too precise'],
    ['0, 0', { lat: 0, lon: 0 }, '0, 0 is not a city'],
    ['a club number with a leading zero', { number: '01234' }, '"number" must be the club number'],
    ['a district written out', { district: 'District 94' }, '"district" must be the district number'],
    ['a division that is not a letter', { division: '24' }, '"division" must be its letter'],
    ['an area with its division in it', { area: 'E24' }, '"area" must be the area number'],
    ['a club that has stopped using it', { status: 'historical' }, '"historical" clubs are not shown'],
    ['a club nobody confirmed', { status: 'unverified' }, '"unverified" clubs are not shown'],
    ['a club that said no', { permission: 'declined' }, 'permission "declined" does not allow'],
    ['a club that was not asked', { permission: 'not_asked' }, 'permission "not_asked" does not allow'],
    ['a review date that is not a month', { lastVerified: '2026-13' }, '"lastVerified" must be a month'],
  ])('refuses %s', (_, more, problem) => {
    expect(clubProblems([club(more)])).toEqual([expect.stringContaining(problem)]);
  });

  it('refuses the same club twice, by number or by name', () => {
    expect(clubProblems([club(), club({ name: 'Uptown Speakers' })])).toEqual(['Uptown Speakers: same number as Downtown Speakers']);
    expect(clubProblems([club(), club({ number: '99', name: 'Downtown  speakers' })])).toEqual(['Downtown  speakers: same name as Downtown Speakers']);
  });

  it('refuses an empty list', () => {
    expect(clubProblems([])).toEqual(['the club list is empty']);
    expect(clubProblems({})).toEqual(['the club list is empty']);
  });
});

it('says when a club has no meeting place', () => {
  expect(clubPlace(club())).toBe('Accra, Ghana');
  expect(clubPlace(club({ onlineOnly: true }))).toBe('Online club, Accra, Ghana');
});

it('says where Toastmasters International files a club, with the division in the area', () => {
  expect(clubUnit(club())).toBe('District 94 · Area E24 · Club 1234');
  expect(clubUnit(club(), { short: true })).toBe('D94 · Area E24 · Club 1234');
});

it('writes the static page\'s list in name order, escaped', () => {
  const html = clubListHtml([club({ name: 'Zebra <b>' }), club({ name: 'Ant & Co' })]);
  expect(html).toContain('Ant &amp; Co, Accra, Ghana, District 94 · Area E24 · Club 1234');
  expect(html).toContain('Zebra &lt;b&gt;, Accra, Ghana');
  expect(html.indexOf('Ant')).toBeLessThan(html.indexOf('Zebra'));
  expect(clubListHtml(clubs).match(/<li>/g)).toHaveLength(clubs.length);
  expect(byName(clubs)).toHaveLength(clubs.length);
});
