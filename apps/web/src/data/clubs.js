/**
 * What may go in clubs.json, and how its clubs are written on the page.
 *
 * clubs.json is public: it ships in the homepage and sits in a public
 * repository. So the check is an allow-list. A field it doesn't know fails the
 * build (vite.config.js) and the tests, and so does anything that looks like a
 * contact detail. README.md here says how to add, correct or remove a club.
 */
const REQUIRED = ['name', 'number', 'city', 'country', 'district', 'division', 'area', 'lat', 'lon', 'status', 'lastVerified', 'permission'];
const OPTIONAL = ['region', 'onlineOnly'];
const TEXT = ['name', 'number', 'city', 'region', 'country', 'district', 'division', 'area', 'status', 'lastVerified', 'permission'];

/** The statuses a club on the homepage can have. The private registry knows more (README.md). */
export const SHOWN_STATUSES = ['confirmed_active', 'known_user', 'signed_up'];

/** Why a club may be shown. One that was not asked and did not name itself needs the owner's decision. */
export const SHOWN_PERMISSIONS = ['approved', 'self_identified', 'owner_decision'];

const CONTACT = /@|https?:|www\.|[\w-]{2,}\.(com|org|net|club|info|app|io|ca|uk|au)\b|\+\d|\d{3}[-. )]+\d{3,}/i;
const LONG_NUMBER = /\d{7,}/; // a phone number without its spaces
const oneDecimal = (n) => Math.abs(n * 10 - Math.round(n * 10)) < 1e-9;
const plain = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function problemsWith(club) {
  const problems = [];
  for (const field of REQUIRED) {
    if (club[field] === undefined || club[field] === '') problems.push(`"${field}" is missing`);
  }
  for (const field of Object.keys(club)) {
    if (!REQUIRED.includes(field) && !OPTIONAL.includes(field)) problems.push(`"${field}" is not a public field`);
  }
  for (const field of TEXT) {
    const value = club[field];
    if (value === undefined) continue;
    if (typeof value !== 'string') problems.push(`"${field}" must be text`);
    else if (CONTACT.test(value) || (field !== 'number' && LONG_NUMBER.test(value))) problems.push(`"${field}" looks like a contact detail`);
    else if (value !== value.trim()) problems.push(`"${field}" starts or ends with a space`);
  }
  for (const [field, limit] of [['lat', 90], ['lon', 180]]) {
    const value = club[field];
    if (value === undefined) continue;
    if (!Number.isFinite(value) || Math.abs(value) > limit) problems.push(`"${field}" must be a number from -${limit} to ${limit}`);
    // One decimal is about 10 km: the city, never the meeting place.
    else if (!oneDecimal(value)) problems.push(`"${field}" is too precise: give the city, to one decimal`);
  }
  if (club.lat === 0 && club.lon === 0) problems.push('0, 0 is not a city');
  if (club.number && !/^[1-9]\d*$/.test(club.number)) problems.push('"number" must be the club number');
  if (club.district && !/^[1-9]\d*$/.test(club.district)) problems.push('"district" must be the district number');
  if (club.division && !/^[A-Z]{1,2}$/.test(club.division)) problems.push('"division" must be its letter, like G');
  if (club.area && !/^[1-9]\d*$/.test(club.area)) problems.push('"area" must be the area number, without the division');
  if (club.onlineOnly !== undefined && club.onlineOnly !== true) problems.push('"onlineOnly" is true or left out');
  if (club.status && !SHOWN_STATUSES.includes(club.status)) problems.push(`"${club.status}" clubs are not shown`);
  if (club.permission && !SHOWN_PERMISSIONS.includes(club.permission)) problems.push(`permission "${club.permission}" does not allow showing the club`);
  if (club.lastVerified && !/^20\d\d-(0[1-9]|1[0-2])$/.test(club.lastVerified)) problems.push('"lastVerified" must be a month, like 2026-12');
  return problems;
}

/** Everything wrong with the club list, one line each; empty when it can ship. */
export function clubProblems(clubs) {
  if (!Array.isArray(clubs) || clubs.length === 0) return ['the club list is empty'];
  const problems = [];
  const seen = new Map();
  clubs.forEach((club, i) => {
    const label = club?.name || `club ${i + 1}`;
    if (!club || typeof club !== 'object') {
      problems.push(`${label}: not a club`);
      return;
    }
    problems.push(...problemsWith(club).map((problem) => `${label}: ${problem}`));
    for (const key of [club.number && `number ${club.number}`, club.name && `name ${plain(String(club.name))}`].filter(Boolean)) {
      if (seen.has(key)) problems.push(`${label}: same ${key.split(' ')[0]} as ${seen.get(key)}`);
      else seen.set(key, label);
    }
  });
  return problems;
}

/** "Accra, Ghana", or "Online club, Shanghai, China" for one with no meeting place. */
export function clubPlace({ city, country, onlineOnly }) {
  return `${onlineOnly ? 'Online club, ' : ''}${city}, ${country}`;
}

/**
 * Where Toastmasters International files a club: "District 61 · Area G63 ·
 * Club 4311". The area carries its division's letter, as districts write it,
 * because some number their areas from 1 in each division.
 */
export function clubUnit({ district, division, area, number }, { short = false } = {}) {
  return `${short ? 'D' : 'District '}${district} · Area ${division}${area} · Club ${number}`;
}

export const countriesOf = (clubs) => [...new Set(clubs.map((club) => club.country))];

export const byName = (clubs) => [...clubs].sort((a, b) => a.name.localeCompare(b.name, 'en'));

const escapeHtml = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** The clubs for index.html's static page, which readers without JavaScript and crawlers get. */
export function clubListHtml(clubs) {
  const items = byName(clubs).map(
    (club) => `<li><span class="static-dot" style="background:#22c55e"></span>${escapeHtml(`${club.name}, ${clubPlace(club)}, ${clubUnit(club)}`)}</li>`,
  );
  return `<ul class="static-features">\n${items.map((item) => `              ${item}`).join('\n')}\n            </ul>`;
}
