/**
 * The prospects page: the ledger in a browser, to look through and keep up.
 *
 * It answers this computer only, and only its own page: the ledger is private,
 * and any website open in the same browser could otherwise try to talk to it.
 * Like the command it never sends anything. What decides whether a club may be
 * written to or named (basis, reference, approve) stays in the command.
 */

import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coldPause, logTouch, recordOutcome, recordStop } from './campaigns.mjs';
import { plainly } from './db.mjs';
import {
  addContact, addEvidence, clubFields, clubHistory, clubsSharingAddress, getClub, lastWrittenTo, listClubs, listContacts, listEvidence, listIdentities, listMerged,
  mergedAway, suppressedAddresses, changeClubFromPage, upsertClub,
} from './ledger.mjs';
import { sameClub } from './listings.mjs';
import { leadsByClub } from './nearby.mjs';
import { hostOf, isoDate, placeOf } from './normalize.mjs';
import { clubProblems, contactProblems } from './rules.mjs';

const PAGE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'outreach', 'page');
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/page.js': ['page.js', 'text/javascript; charset=utf-8'],
  '/page.css': ['page.css', 'text/css; charset=utf-8'],
};
const HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
  // A club's website need not know which page sent its visitor.
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};
const MAX_BODY = 64 * 1024;

const EDITABLE = new Set([
  'name', 'club_number', 'city', 'region', 'country', 'district', 'division', 'area', 'meeting', 'format', 'languages', 'club_type', 'website',
  'usage', 'verified_on', 'closed_on', 'follow_up_on', 'notes',
]);
const TOUCHES = new Set(['visit', 'introduction', 'email', 'form']);

class Refused extends Error {
  constructor(status, message, more = {}) {
    super(message);
    Object.assign(this, { status, more });
  }
}

/** The day it is where the owner is, which in the evening is not the day in UTC. */
const localDay = (now) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** When something happened: now, or noon of an earlier day. */
function timeOf(on, now) {
  const today = localDay(now);
  if (!isoDate(on)) throw new Error('Say on which day, like 2026-12-22.');
  if (on > today) throw new Error('That day has not come yet.');
  return on === today ? now : new Date(`${on}T12:00:00Z`);
}

function editable(fields) {
  for (const name of Object.keys(fields)) if (!EDITABLE.has(name)) throw new Error(`The page doesn't change ${name}.`);
  if (fields.website && !hostOf(fields.website)) throw new Error('A website is a whole address, like https://club.example.');
  return fields;
}

function overview(db, now) {
  const leads = leadsByClub(db, { now });
  return {
    today: localDay(now),
    paused: coldPause(db),
    clubs: listClubs(db).map(({ name_key: _, created_at: __, updated_at: ___, ...club }) => ({
      ...club,
      town: placeOf(club),
      leads: (leads.get(club.id) ?? []).map(({ reference, ...lead }) => ({ ...lead, id: reference.id, name: reference.name })),
    })),
  };
}

function clubPage(db, club, now) {
  const suppressed = suppressedAddresses(db);
  return {
    problems: clubProblems(club, { kind: 'cold', lastOtherOutreachAt: lastWrittenTo(db, club.id), now }),
    contacts: listContacts(db, club.id).map((contact) => ({ ...contact, problems: contactProblems(contact, club, { suppressed, now }) })),
    evidence: listEvidence(db, club.id),
    history: clubHistory(db, club.id),
    sharing: clubsSharingAddress(db, club.id).map(({ name }) => name),
    formerly: listMerged(db, club.id).map(({ name }) => name),
  };
}

/** Add a club, unless it looks like one we have and nobody has said it isn't. */
function addClub(db, { fields, isAnother = false }, now) {
  const club = clubFields(editable(fields));
  const { same, maybe, why } = sameClub(listIdentities(db), club);
  const twin = same ?? maybe;
  if (twin && !isAnother) {
    throw new Refused(409, `This may be ${twin.name}${twin.city ? ` in ${twin.city}` : ''}, which is already here${why ? `: ${why}` : ''}.`, { twin: twin.id });
  }
  const { id } = upsertClub(db, club, { into: null, now });
  addEvidence(db, id, { kind: 'other', note: 'added on the page', observedOn: localDay(now) });
  return { id };
}

function recordEvent(db, club, { what, note, on, address }, now) {
  const at = timeOf(on, now);
  const words = String(note ?? '').trim();
  if (!words && (TOUCHES.has(what) || what === 'demo')) throw new Error('Say in a few words what happened.');
  if (TOUCHES.has(what)) logTouch(db, club.id, { channel: what, note: words, at }, now);
  else if (what === 'demo') addEvidence(db, club.id, { kind: 'demo', note: words, observedOn: on });
  else return recordOutcome(db, club.id, { kind: what, note: words || null, address: address || null, at }, now);
  return {};
}

const ACTIONS = {
  change: (db, club, { fields }, now) => changeClubFromPage(db, club.id, Object.fromEntries(Object.entries(editable(fields)).map(([name, value]) => [name, value || null])), { now }),
  event: recordEvent,
  contact: (db, club, { kind, address, name, role, source }, now) => addContact(db, club.id, { kind, address, name: name || null, role: role || null, source }, now),
  stop: (db, club, { note }, now) => {
    if (!String(note ?? '').trim()) throw new Error('Say why, for whoever looks at this later.');
    return recordStop(db, { clubId: club.id, note: note.trim() }, now);
  },
};

async function bodyOf(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Refused(413, 'That is too long.');
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
  if (!body || typeof body !== 'object') throw new Refused(400, 'Nothing was sent.');
  return body;
}

async function answer(db, request, now) {
  const { pathname } = new URL(request.url, 'http://localhost');
  const [, id, action] = pathname.match(/^\/api\/clubs(?:\/(\d+)(?:\/([a-z]+))?)?$/) ?? [];
  const club = id === undefined ? null : getClub(db, Number(id));
  // A page opened before a merge still shows the row that is gone. What a person
  // meant for it must reach the club it is part of now, and they decide that.
  const merged = id !== undefined && !club ? mergedAway(db, Number(id)) : null;
  if (merged) {
    throw new Refused(410, `Nothing was changed: ${merged.row.name} was merged into ${merged.club.name} after this page was loaded. Do it there if it still holds.`, { merged: merged.club.id });
  }
  if (!pathname.startsWith('/api/clubs') || (id !== undefined && !club)) throw new Refused(404, 'There is no such page.');

  if (request.method === 'GET' && !action) return club ? clubPage(db, club, now) : overview(db, now);
  if (request.method !== 'POST' || (club && !Object.hasOwn(ACTIONS, action ?? ''))) throw new Refused(405, 'The page can\'t do that.');
  const body = await bodyOf(request);
  return (club ? ACTIONS[action](db, club, body, now) : addClub(db, body, now)) ?? {};
}

/**
 * The page's server, not listening yet.
 *
 * @param {{clock?: () => Date}} options
 */
export function pageServer(db, { clock = () => new Date() } = {}) {
  return createServer(async (request, response) => {
    const reply = (status, type, body) => response.writeHead(status, { ...HEADERS, 'Content-Type': type }).end(body);
    const json = (status, value) => reply(status, 'application/json; charset=utf-8', JSON.stringify(value));
    try {
      // Another site can point its own name at this address, but can't change what the browser calls it.
      const { host = '', origin } = request.headers;
      if (![`127.0.0.1:${request.socket.localPort}`, `localhost:${request.socket.localPort}`].includes(host)) throw new Refused(403, 'This page is only for the computer it runs on.');
      if (request.method === 'POST' && (origin !== `http://${host}` || !/^application\/json\b/.test(request.headers['content-type'] ?? ''))) {
        throw new Refused(403, 'That did not come from this page.');
      }
      const file = request.method === 'GET' && Object.hasOwn(FILES, request.url) ? FILES[request.url] : null;
      if (file) return reply(200, file[1], readFileSync(resolve(PAGE, file[0])));
      json(200, await answer(db, request, clock()));
    } catch (error) {
      json(error.status ?? 400, { error: plainly(error.message), ...error.more });
    }
  });
}

/** Start listening on this computer only. Port 0 takes any free one. */
export function listen(server, port) {
  return new Promise((done, failed) => {
    server.once('error', (error) => failed(error.code === 'EADDRINUSE' ? new Error(`Port ${port} is taken: the page may be running already. If not, choose another with --port.`) : error));
    server.listen(port, '127.0.0.1', () => done(`http://127.0.0.1:${server.address().port}/`));
  });
}
