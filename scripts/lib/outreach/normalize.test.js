import { describe, it, expect } from 'vitest';
import { clubNumber, clubType, countryCode, distinctName, divisionAndArea, hostOf, isoDate, languageCodes, meetingFormat, nameKey, regionsAgree, sameTown, townOf, withoutPhoneNumbers } from './normalize.mjs';

describe('nameKey', () => {
  it.each([
    ['Novel O.R.A.T.E. Toastmasters Club', 'Novel ORATE Toastmasters'],
    ['Riverbend toast masters', 'Riverbend Toastmasters Club'],
    ['Club Québec Orateurs', 'Quebec Orateurs TM'],
  ])('%s and %s are one club', (a, b) => {
    expect(nameKey(a)).toBe(nameKey(b));
  });

  it('keeps names in other scripts, and never answers with nothing', () => {
    expect(nameKey('小田原 Toastmasters')).toBe('小田原');
    expect(nameKey('The Toastmasters Club')).toBe('the toastmasters club');
  });
});

describe('distinctName', () => {
  it.each([
    ['Riverbend Speakers Toastmasters Laval', 'Riverbend Speaker'],
    ['Club Les Orateurs de Laval', 'Orateur'],
    ['Saint-Bruno Speakers', 'St. Bruno Speakers TM'],
  ])('%s and %s are one name in Laval', (a, b) => {
    expect(distinctName(a, 'Laval QC')).toBe(distinctName(b, 'Laval QC'));
  });

  it('is empty for a club named after its town alone', () => {
    expect(distinctName('Toastmasters Club of Bengaluru', 'Bangalore')).toBe('');
    expect(distinctName('Bengaluru Speakers', null)).toBe('bangalore speaker');
  });
});

describe('countryCode', () => {
  it.each([['Germany', 'DE'], ['USA', 'US'], ['UK', 'GB'], ['Canada', 'CA'], ['CA', 'CA'], ['Vietnam', 'VN']])('%s is %s', (name, code) => {
    expect(countryCode(name)).toBe(code);
  });

  it('knows no retired code and guesses nothing', () => {
    expect(countryCode('DD')).toBeNull();
    expect(countryCode('Atlantis')).toBeNull();
    expect(countryCode('')).toBeNull();
  });
});

describe('the words of a listing', () => {
  it.each([
    ['online', 'online'],
    ['hybrid (alternates virtual/in-person weekly)', 'hybrid'],
    ['online+hybrid', 'hybrid'],
    ['in-person (online allowed per TI)', 'in_person'],
    ['in-person', 'in_person'],
    ['', 'unknown'],
  ])('format "%s" is %s', (given, format) => {
    expect(meetingFormat(given)).toBe(format);
  });

  it('reads type, languages, division and area', () => {
    expect(clubType('in-person corporate restricted')).toBe('corporate');
    expect(clubType('online (advanced)')).toBe('advanced');
    expect(languageCodes('French & English')).toBe('en,fr');
    expect(languageCodes('Unverified')).toBe('');
    expect(divisionAndArea('Div D Area 01')).toEqual({ division: 'D', area: '1' });
    expect(divisionAndArea('Area G05')).toEqual({ division: 'G', area: '5' });
    expect(divisionAndArea('Div D Ottawa')).toEqual({ division: 'D', area: null });
    expect(divisionAndArea('F')).toEqual({ division: 'F', area: null });
    expect(divisionAndArea('')).toEqual({ division: null, area: null });
  });
});

describe('towns', () => {
  it('takes the province and a note off a city', () => {
    expect(townOf({ city: 'Montreal QC (members QC/FR)' })).toEqual({ city: 'Montreal', region: 'QC' });
    expect(townOf({ city: 'Leawood, KS' })).toEqual({ city: 'Leawood', region: 'KS' });
    expect(townOf({ city: 'Montreal QC', region: 'Quebec' })).toEqual({ city: 'Montreal', region: 'Quebec' });
    expect(townOf({ city: 'Le Mans', region: null })).toEqual({ city: 'Le Mans', region: null });
  });

  it('knows one town written two ways, and two towns with one name', () => {
    expect(sameTown({ city: 'Montréal', region: 'Québec' }, { city: 'Montreal QC' })).toBe(true);
    expect(sameTown({ city: 'Ottawa' }, { city: 'Ottawa ON' })).toBe(true);
    expect(sameTown({ city: 'Portland OR' }, { city: 'Portland', region: 'Maine' })).toBe(false);
    expect(sameTown({ city: null }, { city: null })).toBe(false);
    expect(sameTown({ city: 'Saint-Bruno' }, { city: 'St. Bruno QC' })).toBe(true);
    expect(sameTown({ city: 'Ste-Marthe', region: 'QC' }, { city: 'Sainte-Marthe', region: 'Quebec' })).toBe(true);
    expect(sameTown({ city: 'Bengaluru', region: 'Karnataka' }, { city: 'Bangalore' })).toBe(true);
  });
});

describe('regionsAgree', () => {
  it.each([['QC', 'Québec', true], ['CA', 'California', true], ['ON', 'Ontario', true], ['NSW', 'New South Wales', true], ['NSW', 'Victoria', false], ['BC', 'Quebec', false], ['OR', 'Maine', false], ['', 'Ohio', true]])('%s and %s: %s', (a, b, agree) => {
    expect(regionsAgree(a, b)).toBe(agree);
    expect(regionsAgree(b, a)).toBe(agree);
  });
});

describe('numbers, dates and hosts', () => {
  it('drops leading zeros of a club number and refuses anything else', () => {
    expect(clubNumber('09000613')).toBe('9000613');
    expect(clubNumber('D61')).toBeNull();
  });

  it('takes only real dates', () => {
    expect(isoDate('2026-12-22')).toBe('2026-12-22');
    expect(isoDate('2026-02-30')).toBeNull();
    expect(isoDate('soon')).toBeNull();
  });

  it('finds the host of a web address only', () => {
    expect(hostOf('https://Club.example/contact')).toBe('club.example');
    expect(hostOf('javascript:alert(1)')).toBeNull();
    expect(hostOf('imported from a list')).toBeNull();
  });

  it('takes phone numbers out of notes and leaves dates and club numbers', () => {
    expect(withoutPhoneNumbers('Pres. 438-555-0182, club 90006179, seen 2026-08-20')).toBe('Pres. [number removed], club 90006179, seen 2026-08-20');
    expect(withoutPhoneNumbers('phone +91 98954 55555;')).toBe('phone [number removed];');
    expect(withoutPhoneNumbers('514/555-0100 or 514–555–0100')).toBe('[number removed] or [number removed]');
    expect(withoutPhoneNumbers('visited 2026-08-20 2026-09-03')).toBe('visited 2026-08-20 2026-09-03');
  });
});
