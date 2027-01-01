/**
 * Free text from lists and web pages, turned into the values the ledger
 * compares on. Anything not recognised becomes "unknown" or null, never a guess.
 */

const text = (value) => String(value ?? '').trim();

// Words that say "this is a Toastmasters club" and tell no two clubs apart.
const FILLER = new Set(['toastmasters', 'toastmaster', 'toast', 'masters', 'tm', 'tmc', 'club', 'the']);
const SMALL_WORDS = new Set(['a', 'and', 'at', 'd', 'de', 'des', 'du', 'et', 'in', 'l', 'la', 'le', 'les', 'of', 'on']);

/** Lower case, no accents, "L.E.A.D." as one word, everything else spaces. */
export function foldText(value) {
  return text(value)
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\b(\p{L})\.(?=\p{L}\b)/gu, '$1')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** A club's name for matching: "Riverbend toast masters" and "Riverbend Toastmasters Club" agree. */
export function nameKey(name) {
  const folded = foldText(name);
  return folded.split(' ').filter((word) => !FILLER.has(word)).join(' ') || folded;
}

/** One spelling for a place: "Saint-Bruno" is "St. Bruno", "Ste-Marthe" is "Sainte-Marthe", and Bengaluru was Bangalore. */
const foldPlace = (value) => foldText(value).replace(/\b(sainte?|ste)\b/g, 'st').replace(/\bbengaluru\b/g, 'bangalore');

/**
 * What is left of a club's name without the filler and its own town, in one
 * spelling: "Riverbend Speakers Toastmasters Laval" and "Riverbend Speaker"
 * agree. Empty for a club named after its town alone.
 */
export function distinctName(name, ...cities) {
  const towns = new Set(cities.flatMap((city) => foldPlace(townOf({ city }).city).split(' ')));
  return foldPlace(name)
    .split(' ')
    .filter((word) => !FILLER.has(word) && !SMALL_WORDS.has(word) && !towns.has(word))
    .map((word) => (word.length > 3 ? word.replace(/s$/, '') : word))
    .join(' ');
}

/** "09000613" and "9000613" are one club; anything but digits is no number. */
export function clubNumber(value) {
  const digits = text(value).replace(/^#/, '');
  return /^\d{1,10}$/.test(digits) ? digits.replace(/^0+(?=\d)/, '') : null;
}

const COUNTRY_CODES = (() => {
  const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const codes = new Map();
  for (let a = 65; a <= 90; a += 1) {
    for (let b = 65; b <= 90; b += 1) {
      const code = String.fromCharCode(a, b);
      const name = names.of(code);
      // Retired codes keep today's name ("DD" is also called Germany), and the
      // rules on who may be emailed go by code, so only the current one counts.
      if (name && new Intl.Locale(`und-${code}`).region === code) codes.set(foldText(name), code);
    }
  }
  for (const [alias, code] of [
    ['usa', 'US'], ['us', 'US'], ['united states of america', 'US'],
    ['uk', 'GB'], ['great britain', 'GB'], ['england', 'GB'], ['scotland', 'GB'], ['wales', 'GB'],
    ['czech republic', 'CZ'], ['hong kong', 'HK'], ['macau', 'MO'], ['turkey', 'TR'],
  ]) codes.set(alias, code);
  return codes;
})();
const KNOWN_CODES = new Set(COUNTRY_CODES.values());

/** An ISO country code from a code or an English name, or null. */
export function countryCode(value) {
  const given = text(value);
  if (/^[A-Z]{2}$/.test(given) && KNOWN_CODES.has(given)) return given;
  return COUNTRY_CODES.get(foldText(given)) ?? null;
}

/** 'online' | 'hybrid' | 'in_person' | 'unknown', from a listing's words. */
export function meetingFormat(value) {
  const words = foldText(value);
  const online = /\bonline\b|\bvirtual\b/.test(words);
  const inPerson = /\bin person\b|\bonsite\b/.test(words);
  if (/\bhybrid\b/.test(words) || (online && inPerson)) {
    // "in-person (online allowed)" is an in-person club with a door open.
    return /^in person\b/.test(words) && !/^in person hybrid\b/.test(words) ? 'in_person' : 'hybrid';
  }
  if (online) return 'online';
  return inPerson ? 'in_person' : 'unknown';
}

/** The kind of club its listing says it is. */
export function clubType(value) {
  const words = foldText(value);
  if (/\bcorporate\b|\bcompany\b/.test(words)) return 'corporate';
  if (/\badvanced\b/.test(words)) return 'advanced';
  if (/\buniversity\b|\bcampus\b|\bcollege\b/.test(words)) return 'university';
  return /\bcommunity\b/.test(words) ? 'community' : 'unknown';
}

const LANGUAGES = {
  english: 'en', french: 'fr', german: 'de', spanish: 'es', portuguese: 'pt', italian: 'it', dutch: 'nl',
  swedish: 'sv', danish: 'da', finnish: 'fi', norwegian: 'no', polish: 'pl', czech: 'cs', hungarian: 'hu',
  chinese: 'zh', mandarin: 'zh', cantonese: 'yue', japanese: 'ja', korean: 'ko', arabic: 'ar', hindi: 'hi',
  tamil: 'ta', malayalam: 'ml', russian: 'ru',
};

/** Sorted language codes, comma separated: "French & English" is 'en,fr'. */
export function languageCodes(value) {
  const codes = new Set();
  for (const word of foldText(value).split(' ')) {
    if (LANGUAGES[word]) codes.add(LANGUAGES[word]);
    else if (/^[a-z]{2}$/.test(word) && Object.values(LANGUAGES).includes(word)) codes.add(word);
  }
  return [...codes].sort().join(',');
}

/** "Div D Area 01", "Area G05" and "G5" all become { division: 'D', area: '1' } and so on. */
export function divisionAndArea(value) {
  const given = text(value).toUpperCase();
  const match = given.match(/^(?:DIV(?:ISION)?\s+([A-Z]{1,2})\s+AREA\s+(\d+))$|^(?:AREA\s+)?([A-Z]{1,2})\s?(\d+)$/);
  if (match) return { division: match[1] ?? match[3], area: String(Number(match[2] ?? match[4])) };
  const plain = given.match(/^(?:AREA\s+)?(\d+)$/);
  // "Div D Ottawa", "F": the division is known and the area is not.
  const alone = given.match(/^(?:DIV(?:ISION)?\s+)([A-Z]{1,2})\b|^([A-Z])$/);
  return { division: alone?.[1] ?? alone?.[2] ?? null, area: plain ? String(Number(plain[1])) : null };
}

/** YYYY-MM-DD, or null when it is not a real date. */
export function isoDate(value) {
  const given = text(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(given)) return null;
  const parsed = new Date(`${given}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== given ? null : given;
}

/** The day it is where the owner is, which in the evening is not the day in UTC. */
export const localDay = (now) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** "Montreal QC (online)" as { city: 'Montreal', region: 'QC' }: the lists write one town several ways. */
export function townOf({ city, region }) {
  const given = text(city).replace(/\s*\([^)]*\)/g, '');
  const [, town, code] = given.match(/^(.*[^\s,]),?\s+([A-Z]{2})$/) ?? [null, given, null];
  return { city: town, region: text(region) || code };
}

/** A club's town as people write it: "Montreal, QC". */
export const placeOf = (club) => {
  const { city, region } = townOf(club);
  return [city, region].filter(Boolean).join(', ');
};

/** Whether "QC" and "Quebec" can be one region. Postal codes start like the name and take a later letter of it. */
export function regionsAgree(a, b) {
  if (!a || !b) return true;
  const [short, long] = [foldText(a), foldText(b)].sort((x, y) => x.length - y.length);
  const initials = long.split(' ').map((word) => word[0]).join('');
  return short === long || short === initials || (short.length === 2 && long[0] === short[0] && long.includes(short[1], 1));
}

/** Whether two clubs of one country are in the same town. */
export function sameTown(a, b) {
  const [x, y] = [townOf(a), townOf(b)];
  return Boolean(x.city) && foldPlace(x.city) === foldPlace(y.city) && regionsAgree(x.region, y.region);
}

/** The host of a web address, or null. */
export function hostOf(url) {
  try {
    const parsed = new URL(text(url));
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Phone numbers taken out of a note: we never call, so we never keep them. */
export function withoutPhoneNumbers(value) {
  const isDate = /\b\d{4}-\d{2}-\d{2}\b/g;
  const dates = text(value).match(isDate) ?? [];
  // Dates stand aside while the numbers go: two dates in a row look like one.
  return text(value)
    .replace(isDate, '\u0000')
    .replace(/(?:\+|\b)\d[\d\s()./\p{Pd}]{7,}\d\b/gu, (found) => (found.replace(/\D/g, '').length >= 9 ? '[number removed]' : found))
    .replace(/\u0000/g, () => dates.shift())
    .replace(/\s{2,}/g, ' ');
}
