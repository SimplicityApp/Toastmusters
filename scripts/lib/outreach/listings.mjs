/**
 * Clubs out of a saved map search: Google's business listings (OpenSEO's
 * search_local_businesses) or OpenStreetMap (Overpass), as JSON.
 *
 * Only what says which club it is and where is read. The phone number, the
 * street address and the description stay in the file: we never call, a street
 * address can be someone's home, and descriptions name people. A listing also
 * does not prove that a club still meets, so nothing here counts as checked.
 */

import { inTransaction } from './db.mjs';
import { addEvidenceOnce, listIdentities, upsertClub } from './ledger.mjs';
import { distanceKm } from './nearby.mjs';
import { clubNumber, countryCode, distinctName, hostOf, nameKey, regionsAgree, sameTown, townOf } from './normalize.mjs';

/** The listings in a saved search, whichever service it came from. */
export function listingsIn(data) {
  if (Array.isArray(data?.businesses)) return data.businesses;
  if (!Array.isArray(data?.elements)) throw new Error('This is not a saved map search: it has neither "businesses" (Google) nor "elements" (OpenStreetMap).');
  return data.elements.map(({ type, id, tags = {}, center, lat = center?.lat, lon = center?.lon }) => ({
    title: tags.name,
    url: tags.website ?? tags['contact:website'],
    town: { city: tags['addr:city'], country: tags['addr:country'] },
    latitude: lat,
    longitude: lon,
    check_url: `https://www.openstreetmap.org/${type}/${id}`,
  }));
}

const CODED = [
  // "San Jose, CA 95134", "Montreal, Quebec H3T 2A7", "Bengaluru, Karnataka 560102"
  [/^([A-Z]{2}) \d{5}(?:-\d{4})?$/, 'US'],
  [/^(\p{L}[\p{L} ]*) [A-Z]\d[A-Z] ?\d[A-Z]\d$/u, 'CA'],
  [/^(\p{L}[\p{L} ]*) \d{6}$/u, 'IN'],
];

/** The town in a street address, or nothing when its form is not one we know. */
export function townInAddress(address) {
  const parts = String(address ?? '').split(',').map((part) => part.trim()).filter(Boolean);
  // "India", but not "CA", which is a state here and a country elsewhere.
  if (parts.length && parts.at(-1).length > 3 && countryCode(parts.at(-1))) parts.pop();
  for (const [form, country] of CODED) {
    const region = parts.at(-1)?.match(form)?.[1];
    const city = parts.at(-2);
    if (region) return { region, country, ...(city && !/\d/.test(city) && { city }) };
  }
  return {};
}

/** The club's own page, without the tags that say who sent the visitor. */
function cleanSite(url) {
  const host = hostOf(url);
  // The directory is not a club's own site, and we don't send anyone there.
  if (!host || /(^|\.)toastmasters\.org$/.test(host)) return null;
  const site = new URL(url);
  for (const name of [...site.searchParams.keys()]) if (/^(utm_.*|refid|igshid|igsh|fbclid|gclid)$/.test(name)) site.searchParams.delete(name);
  site.hash = '';
  return site.href;
}

const siteKey = (url) => {
  if (!hostOf(url)) return null;
  const { hostname, pathname, search } = new URL(url);
  return `${hostname.replace(/^www\./, '')}${pathname.replace(/\/$/, '')}${search}`.toLowerCase();
};

const inDirectory = (url) => String(url ?? '').match(/toastmasters\.org\/find-a-club\/(\d+)(?:-([\w-]*[a-z][\w-]*))?/i);
const isGeneric = (name) => nameKey(name).split(' ').every((word) => /^(toastmasters?|international|clubs?|the|tm|\d*)$/.test(word));

/**
 * One listing as ledger fields, or the reason it is not a club we can file.
 *
 * @returns {{club?: Object, evidence?: Object, skip?: string}}
 */
export function readListing(listing, { country = null } = {}) {
  const title = String(listing.title ?? '').replace(/\s+/g, ' ').trim();
  if (/^\W*(permanently )?closed\b/i.test(title) || /\bdefunct\b|\bno longer (meets|active)\b/i.test(listing.description ?? '')) return { skip: 'the listing says it has closed' };

  const directory = inDirectory(listing.url);
  const onTheirHost = hostOf(listing.url)?.match(/^(\d+)\.toastmastersclubs\.org$/);
  const inTitle = title.match(/(?:#|\bclub ?#? ?)(\d{1,8})\b/i);
  const number = clubNumber(directory?.[1] ?? onTheirHost?.[1] ?? inTitle?.[1]);

  // "River Speakers | Les Orateurs": one name is enough to know a club by.
  const [first] = title.split('|');
  let name = isGeneric(first) ? title : first;
  if (inTitle && clubNumber(inTitle[1]) === number) name = name.replace(inTitle[0], ' ');
  name = name.replace(/\bToastmasters International\s*$/i, 'Toastmasters').replace(/\s+/g, ' ').trim();
  if (isGeneric(name) && directory?.[2]) name = directory[2].split('-').filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');
  if (isGeneric(name)) return { skip: 'the listing gives no name of its own' };
  if (/\bdistrict \d+\b/i.test(name) && (/^district \d+$/.test(nameKey(name)) || /^(www\.)?d(istrict)?-?\d+/.test(hostOf(listing.url) ?? ''))) return { skip: 'a district, not a club' };

  const town = listing.town ?? townInAddress(listing.address);
  return {
    club: {
      name, club_number: number, city: town.city, region: town.region, country: town.country ?? country,
      lat: listing.latitude, lon: listing.longitude, website: cleanSite(listing.url),
    },
    evidence: {
      kind: 'public_listing',
      note: `on the map as "${title}"${listing.is_claimed ? ', kept up by its owner' : ''}`,
      sourceUrl: hostOf(listing.check_url) ? listing.check_url : null,
    },
  };
}

// Clubs of one name closer than this are taken for one club.
const NEAR_KM = 100;
const hasPlace = (club) => Number.isFinite(club.lat) && Number.isFinite(club.lon);

/** 'near', 'far', or 'unknown' when the two rows don't say enough. */
function whereabouts(a, b) {
  if (a.country && b.country && a.country !== b.country) return 'far';
  if (hasPlace(a) && hasPlace(b)) return distanceKm(a, b) <= NEAR_KM ? 'near' : 'far';
  if (sameTown(a, b)) return 'near';
  return regionsAgree(townOf(a).region, townOf(b).region) ? 'unknown' : 'far';
}

/** Whether two rows give the same town: 'same', 'other', or 'unknown' when one of them gives none. */
function towns(a, b) {
  if (!townOf(a).city || !townOf(b).city) return 'unknown';
  return sameTown(a, b) ? 'same' : 'other';
}

const holds = (a, b) => Boolean(a && b) && (` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `));

/**
 * Whether one row of the ledger is this club: { sure, why }, or null for no
 * likeness. A town in a name tells clubs apart ("Laval Speakers", "Longueuil
 * Speakers") except between two clubs of that town, so it is left out of the
 * comparison only to find what a person should look at. Two rows that give two
 * towns are never one club for sure.
 */
function likeness(row, club, isTheirSite) {
  const town = towns(row, club);
  const [theirs, ours] = [row, club].map(({ name }) => distinctName(name, row.city, club.city));
  const [theirsWhole, oursWhole] = [row, club].map(({ name }) => distinctName(name));
  const townAlone = !theirs && !ours && town === 'same';

  if (isTheirSite) {
    const agree = town === 'same' ? holds(theirs, ours) || townAlone : town === 'unknown' && holds(theirs, ours) && holds(theirsWhole, oursWhole);
    if (agree) return { sure: true };
  }
  const where = whereabouts(row, club);
  if (where !== 'far' && theirs && theirs === ours) {
    if (where === 'unknown') return { sure: false, why: `the same name, and where ${row.city ? `${row.city} is from here` : 'that one is'} is not recorded` };
    if (town === 'same' || (town === 'unknown' && theirsWhole === oursWhole)) return { sure: true };
    if (town === 'other') return { sure: false, why: `${theirsWhole === oursWhole ? 'the same name' : 'the same name but for the town'}, and that one is in ${row.city}` };
    return { sure: false, why: 'the same name but for a town, in the same area' };
  }
  if (isTheirSite) return { sure: false, why: 'both have the same website' };
  return where === 'near' && (holds(theirs, ours) || townAlone) ? { sure: false, why: 'nearly the same name, in the same area' } : null;
}

/**
 * Which of the ledger's clubs this one is. Map listings write names, towns and
 * links their own way, so a likeness that proves nothing is handed to a person,
 * and so is one that fits several clubs.
 *
 * @param {Object[]} rows - from listIdentities: a club is also known by the rows merged into it
 * @returns {{same?: Object, maybe?: Object, why?: string}} neither when it is a new club
 */
export function sameClub(rows, club) {
  const current = (row) => rows.find((other) => other.id === row.id && !other.formerly);
  const once = (row) => (row.formerly ? `that club was once filed as ${row.name}` : null);
  const say = (...why) => why.filter(Boolean).join('; ');

  const byNumber = club.club_number && (rows.find((row) => !row.formerly && row.club_number === club.club_number) ?? rows.find((row) => row.club_number === club.club_number));
  if (byNumber) {
    const fits = rows.filter((row) => row.id === byNumber.id).find((row) => {
      const [theirs, ours] = [row, club].map(({ name }) => distinctName(name, row.city, club.city));
      return theirs === ours || holds(theirs, ours);
    });
    if (!fits) return { maybe: current(byNumber), why: `both are club #${club.club_number}` };
    return { same: current(fits), ...(once(fits) && { why: once(fits) }) };
  }

  const site = siteKey(club.website);
  const onSite = new Set(rows.filter((row) => site && siteKey(row.website) === site).map((row) => row.id));
  const sure = new Map();
  let maybe = {};
  for (const row of rows) {
    const twoNumbers = row.club_number && club.club_number;
    if (twoNumbers && !row.formerly) continue; // Two numbers, two clubs.
    // A site that several clubs give lists them all, and is no one's own.
    const found = likeness(row, club, onSite.size === 1 && siteKey(row.website) === site);
    if (!found) continue;
    if (found.sure && !twoNumbers) {
      if (!sure.has(row.id)) sure.set(row.id, row);
    } else maybe = { maybe: current(row), why: say(twoNumbers ? `that club is #${row.club_number}` : found.why, once(row)) };
  }
  if (sure.size > 1) {
    const clubs = [...sure.values()].map(current);
    return { maybe: clubs[0], why: `it fits ${clubs.length} clubs here: ${clubs.map((one) => `${one.name}${one.city ? ` in ${one.city}` : ''} (id ${one.id})`).join(', ')}` };
  }
  const [row] = sure.values();
  return row ? { same: current(row), ...(once(row) && { why: once(row) }) } : maybe;
}

/**
 * File the clubs of a saved search. Fills blanks of a club the ledger already
 * has and says which one it took the listing for, and leaves out what might be
 * one of them under another name.
 *
 * @param {Object[]} listings - from listingsIn
 * @param {{observedOn: string, country?: string, now?: Date}} options
 *   country: where the search was made, for an address that doesn't say
 */
export function captureListings(db, listings, { observedOn, country, now = new Date() }) {
  const result = { created: 0, updated: 0, unchanged: 0, matched: [], skipped: [], unsure: [], problems: [] };
  const inCountry = country ? countryCode(country) : null;
  if (country && !inCountry) throw new Error(`Not a country I know: ${country}`);
  inTransaction(db, () => {
    for (const listing of listings) {
      const { club, evidence, skip } = readListing(listing, { country: inCountry });
      const label = listing.title || 'a listing without a name';
      if (skip) {
        result.skipped.push(`${label}: ${skip}`);
        continue;
      }
      const { same, maybe, why } = sameClub(listIdentities(db), club);
      const listed = `${label}${club.city ? ` (${club.city})` : ''}`;
      if (maybe) {
        result.unsure.push(`${listed} may be ${maybe.name} (id ${maybe.id}): ${why}`);
        continue;
      }
      try {
        const { id, created, changed } = upsertClub(db, club, { into: same?.id ?? null, now });
        addEvidenceOnce(db, id, { ...evidence, observedOn });
        result[created ? 'created' : changed.length ? 'updated' : 'unchanged'] += 1;
        if (same) result.matched.push(`${listed} is ${same.name}${same.city ? ` in ${same.city}` : ''} (id ${id})${why ? `, ${why}` : ''}${changed.length ? `; filled in ${changed.join(', ')}` : ''}`);
      } catch (error) {
        result.problems.push(`${label}: ${error.message}`);
      }
    }
  });
  return result;
}
