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
import { addEvidenceOnce, listClubs, upsertClub } from './ledger.mjs';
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

const holds = (a, b) => Boolean(a && b) && (` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `));

/**
 * Which of the ledger's clubs this one is. Map listings write names, towns and
 * links their own way, so a likeness that proves nothing is handed to a person.
 *
 * @returns {{same?: Object, maybe?: Object, why?: string}} neither when it is a new club
 */
export function sameClub(clubs, club) {
  const byNumber = club.club_number && clubs.find((other) => other.club_number === club.club_number);
  const names = (other) => [distinctName(other.name, other.city, club.city), distinctName(club.name, other.city, club.city)];
  if (byNumber) {
    const [theirs, ours] = names(byNumber);
    return theirs === ours || holds(theirs, ours) ? { same: byNumber } : { maybe: byNumber, why: `both are club #${club.club_number}` };
  }
  const site = siteKey(club.website);
  const onSite = clubs.filter((other) => site && siteKey(other.website) === site);
  let maybe = {};
  for (const other of clubs) {
    if (other.club_number && club.club_number) continue; // Two numbers, two clubs.
    const [theirs, ours] = names(other);
    // A site that several clubs give lists them all, and is no one's own.
    if (onSite.length === 1 && other === onSite[0]) {
      if (holds(theirs, ours) || (!theirs && !ours && sameTown(other, club))) return { same: other };
      maybe = { maybe: other, why: 'both have the same website' };
    }
    const where = whereabouts(other, club);
    if (where === 'far') continue;
    if (theirs && theirs === ours) {
      if (where === 'near') return { same: other };
      maybe = { maybe: other, why: `the same name, and where ${other.city ? `${other.city} is from here` : 'that one is'} is not recorded` };
    } else if (where === 'near' && (holds(theirs, ours) || (!theirs && !ours && sameTown(other, club)))) {
      maybe = { maybe: other, why: 'nearly the same name, in the same area' };
    }
  }
  return maybe;
}

/**
 * File the clubs of a saved search. Fills blanks of a club the ledger already
 * has, and leaves out what might be one of them under another name.
 *
 * @param {Object[]} listings - from listingsIn
 * @param {{observedOn: string, country?: string, now?: Date}} options
 *   country: where the search was made, for an address that doesn't say
 */
export function captureListings(db, listings, { observedOn, country, now = new Date() }) {
  const result = { created: 0, updated: 0, unchanged: 0, skipped: [], unsure: [], problems: [] };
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
      const { same, maybe, why } = sameClub(listClubs(db), club);
      if (maybe) {
        result.unsure.push(`${label}${club.city ? ` (${club.city})` : ''} may be ${maybe.name} (id ${maybe.id}): ${why}`);
        continue;
      }
      try {
        const { id, created, changed } = upsertClub(db, club, { into: same?.id ?? null, now });
        addEvidenceOnce(db, id, { ...evidence, observedOn });
        result[created ? 'created' : changed.length ? 'updated' : 'unchanged'] += 1;
      } catch (error) {
        result.problems.push(`${label}: ${error.message}`);
      }
    }
  });
  return result;
}
