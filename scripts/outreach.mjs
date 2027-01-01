#!/usr/bin/env node
/**
 * Club outreach by hand: the private ledger of clubs and contacts, the clubs
 * near one that uses the timer, and small campaigns the owner approves word by
 * word and sends from their own mailbox. This command never sends anything.
 *
 *   npm run outreach -- help
 *
 * The procedure and the rules behind the refusals: docs/OUTREACH.md.
 */

import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isEmailish } from '../worker/email.js';
import { loadAudience } from './lib/announce.mjs';
import {
  SENDER_ADDRESSES, SENDER_SETTINGS, approveDrafts, campaignReport, closeCampaign, coldPause, coldRoom, createCampaign, draftsToReview, dueMessages,
  editMessage, getCampaign, logTouch, markSent, pickClub, purgeOldContacts, recordOutcome, recordStop, resumeCold, senderAddress, senderProblems, unpickClub,
} from './lib/outreach/campaigns.mjs';
import { parseCsv, toCsv } from './lib/outreach/csv.mjs';
import { backupLedger, checkoutOf, ledgerPath, openLedger, plainly } from './lib/outreach/db.mjs';
import { importClubs } from './lib/outreach/import.mjs';
import {
  addContact, addEvidence, applyAppRecords, clubHistory, earlierMerge, findClub, getClub, getContact, getSetting, listClubs, listContacts, listEvidence, listMerged,
  mergeClubs, mergePreview, recordEarlierMerge, setBasis, setSetting, suppressedAddresses, updateClub,
} from './lib/outreach/ledger.mjs';
import { captureListings, listingsIn } from './lib/outreach/listings.mjs';
import { distanceKm, nearbyClubs, referenceChoices } from './lib/outreach/nearby.mjs';
import { isoDate } from './lib/outreach/normalize.mjs';
import { listen, pageServer } from './lib/outreach/page.mjs';
import { contactProblems, namingProblem } from './lib/outreach/rules.mjs';
import { wranglerKv } from './lib/wrangler-kv.mjs';

const TEMPLATES = resolve(dirname(fileURLToPath(import.meta.url)), 'outreach', 'templates.json');

const HELP = `Usage: npm run outreach -- <command>

A <club> is its ledger id (12), its club number (#900015) or its whole name. A part of the name
will do for club, near, merge and record-merge: they write nothing, or show the club and ask first.

The ledger
  import <file.csv> [--overwrite] [--evidence <kind>] [--observed-on <date>]
                                   add clubs from a list; fills blanks unless --overwrite
  capture <file.json> [--country <CC>] [--observed-on <date>]
                                   add clubs from a saved map search (Google or OpenStreetMap)
  clubs [--status <s>] [--district <d>] [--country <CC>] [--due]
                                   --due: only those whose follow_up_on has come
  page [--port <n>]                see and manage all of it in the browser, on this computer only
  club <club>                      everything held on one club
  set <club> <field>=<value> ...   change facts; an empty value clears a field
  evidence <club> --kind <kind> --note <text> [--url <page>] [--with <club>] [--on <date>]
  contact <club> --kind <kind> --address <address> --source <page or how we got it> [--name <n>] [--role <r>]
  basis <contact id> --basis express|customer|inquiry --note <evidence> --on <date>
  basis <contact id> --basis published --url <page> --no-refusal-on-page --on <date> [--kind <kind>]
  reference <club> --yes|--no --note <who said it and where> --on <date>
  stop <club or address> --reason <why>
  merge <club> --into <club>       two rows are one club: move everything to the second, delete the first.
                                   Shows what changes, makes a backup and asks you to type the id
  record-merge <old id> --into <club> --name <old name> [--number <old number>] [--website <old page>]
                                   remember a row merged before the ledger kept them; asks and backs up too
  settings [<name>=<value> ...]    who the messages are from

Clubs nearby
  near                             the clubs that could be a reference, and how many clubs each has around it
  near <club> [--limit <n>] [--csv <file>]

Campaigns
  templates
  campaign <id> --template <name or file.json> [--reference <club>] [--name <n>]
  pick <campaign> <club> --hook <sentence> [--contact <id>]
  unpick <campaign> <club>         take it out again, if nothing was sent
  review <campaign>                every draft in full, with what stands against it
  edit <message id> [--body-file <file>] [--subject <s>]
                                   the last lines (sender, how to stop) are kept
  approve <campaign> --by <name>   asks you to type the number of messages
  next <campaign>                  what may go today, ready to copy into your mail
  sent <message id>
  log <club> --channel visit|introduction|email|form|other --note <text> [--on <date>]
  outcome <club> <kind> [--note <text>] [--message <id>] [--address <address>]
                                   "replied" is a person's answer, never an automatic reply
  resume --note <what changed>     after a pause
  report [<campaign>]
  close <campaign>                 what was not sent never will be

Housekeeping
  sync [--env production|dev]      read who unsubscribed from the announcement email
  purge [--apply]                  contacts past the retention period
  backup`;

const OPTIONS = {
  ...Object.fromEntries(
    ['status', 'district', 'country', 'evidence', 'observed-on', 'kind', 'note', 'url', 'with', 'into', 'on', 'address', 'source', 'name', 'role',
      'number', 'website', 'basis', 'reason', 'limit', 'csv', 'template', 'reference', 'hook', 'contact', 'body-file', 'subject', 'by', 'channel', 'message', 'env', 'port'].map((name) => [name, { type: 'string' }])
  ),
  ...Object.fromEntries(['overwrite', 'due', 'no-refusal-on-page', 'yes', 'no', 'apply', 'help'].map((name) => [name, { type: 'boolean' }])),
};

const today = () => new Date().toISOString().slice(0, 10);
const say = (line = '') => console.log(line);
const need = (value, what) => {
  if (value === undefined || value === '') throw new Error(`Needs ${what}. See "npm run outreach -- help".`);
  return value;
};

const whole = (value, what) => {
  if (!/^[1-9]\d*$/.test(String(value ?? ''))) throw new Error(`Needs ${what}, a whole number${value === undefined ? '' : `, not "${value}"`}.`);
  return Number(value);
};
const dateFrom = (value, what) => {
  if (!isoDate(value)) throw new Error(`${what} is a date like ${today()}, not "${value}".`);
  return value;
};

/** Keep a list beside the ledger, never over another one of the same name. */
function keepList(path) {
  const kept = join(dirname(ledgerPath()), 'imports');
  if (dirname(path) === kept) return;
  mkdirSync(kept, { recursive: true, mode: 0o700 });
  let target = join(kept, basename(path));
  if (existsSync(target)) {
    if (readFileSync(target).equals(readFileSync(path))) return;
    target = join(kept, `${new Date().toISOString().replace(/[:.]/g, '-')}-${basename(path)}`);
  }
  copyFileSync(path, target, constants.COPYFILE_EXCL);
  chmodSync(target, 0o600);
}

async function typed(question, expected) {
  if (!process.stdin.isTTY) throw new Error('This needs a person at a terminal to confirm it.');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await prompt.question(question)).trim() === expected;
  } finally {
    prompt.close();
  }
}

/** Who unsubscribed from the announcement email, read fresh from the app's records. */
async function syncAppRecords(db, env = 'production') {
  const result = applyAppRecords(db, await loadAudience(wranglerKv({ env })));
  say(`Checked the app's records: ${result.suppressed} newly unsubscribed, ${result.users} club(s) found to have added the app already.`);
}

const pairs = (args) =>
  args.map((arg) => {
    const at = arg.indexOf('=');
    if (at < 1) throw new Error(`Write it as name=value: ${arg}`);
    return [arg.slice(0, at), arg.slice(at + 1)];
  });

const line = (club) =>
  `${String(club.id).padStart(4)}  ${club.name}${club.club_number ? ` #${club.club_number}` : ''} | ${[club.city, club.country].filter(Boolean).join(', ')} | D${club.district ?? '?'} | ${club.status}`;

/** Show what is about to change, ask for a typed yes, and copy the ledger first. True when it may go ahead. */
async function agreed(db, lines, question, expected) {
  say(lines.map((one) => `  ${one}`).join('\n'));
  if (!(await typed(`\n${question} Type ${expected}: `, expected))) return false;
  say(`Copied the ledger to ${backupLedger(db, ledgerPath())}`);
  return true;
}

function showMessage(message) {
  say(`\n===== message ${message.id}: ${message.club_name}, step ${message.step} =====`);
  say(`${message.channel === 'form' ? 'Form' : 'To'}: ${message.address ?? 'contact deleted'}`);
  say(`Subject: ${message.subject}\n\n${message.body}`);
}

const commands = {
  import(db, [file], flags) {
    const path = resolve(need(file, 'a CSV file'));
    const result = importClubs(db, parseCsv(readFileSync(path, 'utf8')), {
      source: basename(path), observedOn: flags['observed-on'] ?? today(), overwrite: flags.overwrite, evidence: flags.evidence,
    });
    // The list has columns the ledger does not.
    keepList(path);
    say(`${result.created} added, ${result.updated} filled in, ${result.unchanged} unchanged, ${result.skipped} left out as tests, ${result.contacts} contact(s) added.`);
    for (const problem of result.problems) say(`  ${problem}`);
  },

  capture(db, [file], flags) {
    const path = resolve(need(file, 'a saved map search, as JSON'));
    const result = captureListings(db, listingsIn(JSON.parse(readFileSync(path, 'utf8'))), { observedOn: dateFrom(flags['observed-on'] ?? today(), '--observed-on'), country: flags.country });
    keepList(path);
    say(`${result.created} added, ${result.updated} filled in, ${result.unchanged} unchanged, ${result.skipped.length + result.unsure.length + result.problems.length} left out.`);
    for (const [title, lines] of [['Taken for a club that is here', result.matched], ['Not clubs to file', result.skipped], ['Maybe already here. If it is another club, add it on the page', result.unsure], ['Problems', result.problems]]) {
      if (lines.length) say(`\n${title}:\n  ${lines.join('\n  ')}`);
    }
  },

  clubs(db, _, flags) {
    const rows = listClubs(db).filter(
      (club) => (!flags.status || club.status === flags.status) && (!flags.district || club.district === flags.district) && (!flags.country || club.country === flags.country) &&
        (!flags.due || (club.follow_up_on && club.follow_up_on <= today()))
    );
    rows.forEach((club) => say(line(club)));
    const counts = {};
    for (const club of rows) counts[club.status] = (counts[club.status] ?? 0) + 1;
    say(`\n${rows.length} club(s): ${Object.entries(counts).map(([status, n]) => `${n} ${status}`).join(', ') || 'none'}`);
  },

  async page(db, _, flags) {
    const server = pageServer(db);
    say(`${await listen(server, flags.port === undefined ? 4270 : whole(flags.port, '--port'))}\n\nOpen that in your browser. Only this computer can. Ctrl+C stops it.`);
    await new Promise((stop) => process.once('SIGINT', stop).once('SIGTERM', stop));
    server.close();
    server.closeAllConnections();
  },

  club(db, [query]) {
    const club = findClub(db, need(query, 'a club'), { partOfName: true });
    for (const [name, value] of Object.entries(club)) {
      if (value !== null && value !== '' && !['name_key', 'created_at', 'updated_at'].includes(name)) say(`${name.padEnd(22)}${value}`);
    }
    for (const row of listMerged(db, club.id)) say(`${'merged into it'.padEnd(22)}${row.name}${row.old_id ? ` (row ${row.old_id})` : ''}, ${row.merged_at.slice(0, 10)}`);
    const suppressed = suppressedAddresses(db);
    say('\nContacts');
    for (const contact of listContacts(db, club.id)) {
      const problems = contactProblems(contact, club, { suppressed });
      say(`  ${contact.id}  ${contact.kind}  ${contact.address}  (${contact.source})`);
      say(`      ${problems.length ? `may not be written to: ${problems.join('; ')}` : `may be written to: ${contact.basis}, ${contact.basis_note} (${contact.basis_on})`}`);
    }
    say('\nEvidence');
    for (const item of listEvidence(db, club.id)) say(`  ${item.observed_on}  ${item.kind}: ${item.note}${item.source_url ? ` ${item.source_url}` : ''}`);
    say('\nOutreach');
    for (const item of clubHistory(db, club.id)) say(`  ${item.at.slice(0, 10)}  ${item.what}`);
  },

  set(db, [query, ...changes]) {
    const club = findClub(db, need(query, 'a club'));
    const fields = Object.fromEntries(pairs(changes).map(([name, value]) => [name, value === '' ? null : value]));
    if (Object.keys(fields).some((name) => name.startsWith('reference_'))) throw new Error('Use "reference" for that: it records who said yes.');
    if (!changes.length) throw new Error('Say what to set, as <field>=<value>.');
    updateClub(db, club.id, fields);
    say(`Updated ${club.name}.`);
  },

  evidence(db, [query], flags) {
    const club = findClub(db, need(query, 'a club'));
    addEvidence(db, club.id, {
      kind: need(flags.kind, '--kind'), note: need(flags.note, '--note'), sourceUrl: flags.url ?? null,
      relatedClubId: flags.with ? findClub(db, flags.with).id : null, observedOn: flags.on ?? today(),
    });
    say(`Recorded for ${club.name}.`);
  },

  contact(db, [query], flags) {
    const club = findClub(db, need(query, 'a club'));
    const { id, created } = addContact(db, club.id, {
      kind: need(flags.kind, '--kind'), address: need(flags.address, '--address'), source: need(flags.source, '--source'), name: flags.name, role: flags.role,
    });
    say(`${created ? 'Added' : 'Already there:'} contact ${id}. It can't be written to until "basis ${id}" says why it may be.`);
  },

  basis(db, [id], flags) {
    const basis = need(flags.basis, '--basis');
    let { note } = flags;
    if (basis === 'published') {
      need(flags.url, '--url, the page the address is published on');
      if (!flags['no-refusal-on-page']) {
        throw new Error('Look at the page first. Many club sites say contact details are not for solicitation; if this one does, the club may not be written to. If it says nothing of the kind, add --no-refusal-on-page.');
      }
      note = `published at ${flags.url}; the page has no word against such messages${note ? `; ${note}` : ''}`;
    }
    setBasis(db, whole(id, 'a contact id (see "club")'), { basis, note: need(note, '--note, the evidence'), on: need(flags.on, '--on, the date'), source: flags.url, kind: flags.kind });
    const contact = getContact(db, Number(id));
    const club = getClub(db, contact.club_id);
    const problems = contactProblems(contact, club, { suppressed: suppressedAddresses(db) });
    if (club.do_not_contact_on) problems.push(`the club is marked do not contact (${club.do_not_contact_reason})`);
    say(problems.length ? `Recorded, but it still may not be written to: ${problems.join('; ')}.` : 'Recorded. It may be written to.');
  },

  reference(db, [query], flags) {
    const club = findClub(db, need(query, 'a club'));
    if (Boolean(flags.yes) === Boolean(flags.no)) throw new Error('Say --yes or --no.');
    updateClub(db, club.id, { reference_status: flags.yes ? 'approved' : 'declined', reference_note: need(flags.note, '--note, who said it and where'), reference_on: need(flags.on, '--on, the date') });
    const problem = namingProblem(getClub(db, club.id));
    say(flags.yes && problem ? `Recorded, but ${club.name} still may not be named to other clubs: it ${problem}.` : `${club.name} ${flags.yes ? 'may' : 'may not'} be named to other clubs.`);
  },

  stop(db, [target], flags) {
    const reason = need(flags.reason, '--reason');
    const isAddress = need(target, 'a club or an address').includes('@');
    const { clubs, paused } = recordStop(db, isAddress ? { address: target, note: reason } : { clubId: findClub(db, target).id, note: reason });
    if (isAddress) say(`${target} will not be written to again.`);
    if (clubs.length) say(`Marked do not contact: ${clubs.join('; ')}.`);
    say('If they also get the announcement email, opt them out there too: docs/EMAIL_ANNOUNCEMENTS.md, "Opting someone out by hand".');
    if (paused) say(`All cold outreach is now paused: ${paused}. Look at why before "resume".`);
  },

  async merge(db, [query], flags) {
    const [from, into] = [need(query, 'a club'), need(flags.into, '--into, the club to keep')].map((given) => findClub(db, given, { partOfName: true }));
    const shown = mergePreview(db, from.id, into.id);
    say(`Row ${from.id} becomes part of row ${into.id}, and row ${from.id} is deleted:\n${line(from)}\n${line(into)}\n`);
    if ([from, into].every((club) => club.lat !== null && club.lon !== null)) say(`  distance: ${Math.round(distanceKm(from, into))} km`);
    if (!(await agreed(db, shown, `Are these one club? This deletes row ${from.id}.`, String(from.id)))) return say('Not merged.');
    mergeClubs(db, from.id, into.id, new Date(), { shown });
    say(`${from.name} (id ${from.id}) is now part of ${into.name} (id ${into.id}).`);
  },

  async 'record-merge'(db, [id], flags) {
    const oldId = whole(id, 'the id the old row had');
    const into = findClub(db, need(flags.into, '--into, the club it was merged into'), { partOfName: true });
    const old = { oldId, name: need(flags.name, '--name, what the old row was called'), number: flags.number, website: flags.website };
    const { lines: shown } = earlierMerge(db, into.id, old);
    say(`Record that row ${oldId} was merged into row ${into.id} earlier:\n`);
    if (!(await agreed(db, shown, 'Is this right?', String(oldId)))) return say('Not recorded.');
    recordEarlierMerge(db, into.id, old, new Date(), { shown });
    say(`${into.name} (id ${into.id}) is now also known as ${flags.name}.`);
  },

  settings(db, args) {
    for (const [name, value] of pairs(args)) {
      if (!(name in SENDER_SETTINGS)) throw new Error(`Not a setting: ${name}. There are ${Object.keys(SENDER_SETTINGS).join(', ')}.`);
      if (Object.values(SENDER_ADDRESSES).includes(name) && !isEmailish(value.trim())) throw new Error(`${name} is an address alone, like sam@example.com, not "${value}".`);
      setSetting(db, name, need(value.trim(), `a value for ${name}`));
    }
    for (const [name, what] of Object.entries(SENDER_SETTINGS)) say(`${name.padEnd(21)}${getSetting(db, name) ?? `not set (${what})`}`);
  },

  near(db, [query], flags) {
    if (query === undefined && flags.csv === undefined && flags.limit === undefined) {
      const choices = referenceChoices(db);
      for (const { club, candidates, mayEmail } of choices) {
        say(`${line(club)} | ${candidates} nearby, ${mayEmail} may be written to | may be named: ${club.reference_status === 'approved' ? 'yes' : club.reference_status === 'declined' ? 'no' : 'not asked'}`);
      }
      return say(`\n${choices.length} club(s) that use the timer. See the clubs around one with "near <club>".`);
    }
    const reference = findClub(db, need(query, 'a club'), { partOfName: true });
    const { candidates, excluded } = nearbyClubs(db, reference);
    const shown = candidates.slice(0, flags.limit === undefined ? 20 : whole(flags.limit, '--limit'));
    say(`Near ${reference.name} (${[reference.city, reference.country].filter(Boolean).join(', ')}, D${reference.district ?? '?'})`);
    say(`Naming it to these clubs: ${namingProblem(reference) ? `NOT allowed, it ${namingProblem(reference)}` : `allowed (${reference.reference_note}, ${reference.reference_on})`}\n`);
    for (const { club, score, why, routes, unsure } of shown) {
      say(`${String(score).padStart(3)}  ${line(club).trim()}`);
      say(`       why: ${why.join('; ')}`);
      say(`       reach: ${routes.join(', then ') || 'no open route yet'}`);
      if (unsure.length) say(`       check: ${unsure.join('; ')}`);
    }
    say(`\n${candidates.length} candidate(s)${candidates.length > shown.length ? `, ${shown.length} shown` : ''}. Left out: ${excluded.length}`);
    for (const { club, reason } of excluded) say(`  ${club.name}: ${reason}`);
    if (flags.csv) {
      const file = resolve(flags.csv);
      if (checkoutOf(file)) throw new Error('The shortlist is private; write it outside the repository.');
      writeFileSync(
        file,
        toCsv(['score', 'club', 'number', 'city', 'district', 'why', 'reach', 'check'], candidates.map(({ club, score, why, routes, unsure }) => ({
          score, club: club.name, number: club.club_number, city: club.city, district: club.district, why: why.join('; '), reach: routes.join(', then '), check: unsure.join('; '),
        }))),
        { mode: 0o600 }
      );
      chmodSync(file, 0o600);
      say(`\nWritten to ${file}`);
    }
  },

  templates() {
    for (const [name, template] of Object.entries(JSON.parse(readFileSync(TEMPLATES, 'utf8')))) say(`${name} (${template.steps.length} message(s)): ${template.about}`);
  },

  campaign(db, [id], flags) {
    const wanted = need(flags.template, '--template');
    const ours = JSON.parse(readFileSync(TEMPLATES, 'utf8'));
    const template = ours[wanted] ?? (existsSync(wanted) ? JSON.parse(readFileSync(wanted, 'utf8')) : null);
    if (!template) throw new Error(`No template "${wanted}".`);
    const campaign = createCampaign(db, { id, name: flags.name, kind: template.kind, steps: template.steps, referenceClubId: flags.reference ? findClub(db, flags.reference).id : null });
    say(`Created ${campaign.id} (${campaign.kind}, ${campaign.steps.length} message(s) per club).`);
    for (const problem of senderProblems(db, campaign.kind)) say(`  before picking clubs: ${problem}`);
  },

  pick(db, [campaign, query], flags) {
    const club = findClub(db, need(query, 'a club'));
    const ids = pickClub(db, campaign, club.id, { hook: need(flags.hook, '--hook'), contactId: flags.contact === undefined ? null : whole(flags.contact, '--contact') });
    say(`${club.name}: ${ids.length} draft(s), message ${ids.join(' and ')}. Read them with "review ${campaign}".`);
  },

  unpick(db, [campaign, query]) {
    const club = findClub(db, need(query, 'a club'));
    unpickClub(db, campaign, club.id);
    say(`${club.name} is out of ${campaign}.`);
  },

  review(db, [campaign]) {
    const drafts = draftsToReview(db, need(campaign, 'a campaign'));
    for (const draft of drafts) {
      showMessage(draft);
      for (const problem of draft.problems) say(`!! ${problem}`);
    }
    say(`\n${drafts.length} draft(s), ${drafts.filter((draft) => draft.problems.length).length} with a problem.`);
  },

  edit(db, [id], flags) {
    editMessage(db, whole(id, 'a message id (see "review")'), { subject: flags.subject, body: flags['body-file'] ? readFileSync(resolve(flags['body-file']), 'utf8').trim() : undefined });
    say(`Message ${id} changed. It is a draft until it is approved again.`);
  },

  async approve(db, [campaign], flags) {
    const by = need(flags.by, '--by, your name');
    const drafts = draftsToReview(db, need(campaign, 'a campaign'));
    if (!drafts.length) return say('No drafts to approve.');
    drafts.forEach(showMessage);
    const clubs = new Set(drafts.map((draft) => draft.club_id)).size;
    const count = String(drafts.length);
    if (!(await typed(`\nApprove these ${count} message(s) to ${clubs} club(s), exactly as written? Type ${count}: `, count))) return say('Not approved.');
    say(`Approved ${approveDrafts(db, campaign, { shown: drafts, by })} message(s).`);
  },

  async next(db, [campaign], flags) {
    need(campaign, 'a campaign');
    // Someone who unsubscribed this morning must not hear from us this
    // afternoon, so a failed check stops here rather than being skipped.
    await syncAppRecords(db, flags.env);
    const { ready, waiting, stopped } = dueMessages(db, campaign);
    if (stopped) return say(`Nothing may go: ${stopped}.`);
    ready.forEach(showMessage);
    if (ready.some((message) => message.step > 1)) say('\nSome are follow-ups. Look for an answer in your inbox first, and record it with "outcome": that drops the follow-up.');
    say(`\n${ready.length} may go now. Send each from ${senderAddress(db, getCampaign(db, campaign).kind)}, then run "sent <message id>".`);
    for (const message of waiting) say(`  waiting: ${message.id} ${message.club_name}, step ${message.step}: ${message.why.join('; ')}`);
    say(`Cold messages left under the limits: ${coldRoom(db)}`);
  },

  sent(db, [id]) {
    markSent(db, whole(id, 'a message id (see "next")'));
    say(`Message ${id} recorded as sent.`);
  },

  log(db, [query], flags) {
    const club = findClub(db, need(query, 'a club'));
    logTouch(db, club.id, { channel: need(flags.channel, '--channel'), note: need(flags.note, '--note'), at: new Date(`${dateFrom(flags.on ?? today(), '--on')}T12:00:00Z`) });
    say(`Logged for ${club.name}.`);
  },

  outcome(db, [query, kind], flags) {
    const club = findClub(db, need(query, 'a club'));
    const { paused } = recordOutcome(db, club.id, { kind: need(kind, 'what happened'), note: flags.note, messageId: flags.message === undefined ? null : whole(flags.message, '--message'), address: flags.address });
    say(`Recorded for ${club.name}: ${kind}.`);
    if (paused) say(`All cold outreach is now paused: ${paused}. Look at why before "resume".`);
  },

  async resume(db, _, flags) {
    const note = need(flags.note, '--note, what was wrong and what changed');
    const reason = coldPause(db);
    if (!reason) return say('Cold outreach is not paused.');
    if (!(await typed(`Paused: ${reason}. Type resume to go on: `, 'resume'))) return say('Still paused.');
    resumeCold(db, note);
    say('Cold outreach may go on.');
  },

  report(db, [campaign]) {
    const ids = campaign ? [campaign] : db.prepare('SELECT id FROM campaigns ORDER BY created_at').all().map((row) => row.id);
    for (const id of ids) {
      const { campaign: one, status, clubsWrittenTo, outcomes } = campaignReport(db, id);
      const of = (kind) => `${outcomes[kind] ?? 0}${clubsWrittenTo ? ` (${Math.round((100 * (outcomes[kind] ?? 0)) / clubsWrittenTo)}%)` : ''}`;
      say(`${one.id}: ${one.name} (${one.kind}, ${one.status})`);
      if (one.reference_club_id) say(`  reference club    ${getClub(db, one.reference_club_id).name}`);
      say(`  messages          ${['draft', 'approved', 'sent', 'dropped'].map((name) => `${status[name] ?? 0} ${name}`).join(', ')}`);
      say(`  clubs written to  ${clubsWrittenTo}`);
      say(`  replied ${of('replied')}, demo booked ${of('demo_booked')}, first timer start ${of('first_timer_start')}, activated ${of('activated')}, installed ${of('installed')}, Pro ${of('pro_started')}, referred ${of('referred')}`);
      say(`  declined ${of('declined')}, asked to stop ${of('opted_out')}, bounced ${of('bounced')}, spam ${of('complained')}\n`);
    }
    const pause = coldPause(db);
    say(pause ? `Cold outreach is paused: ${pause}.` : `Cold outreach is open; ${coldRoom(db)} message(s) left under the limits.`);
  },

  close(db, [campaign]) {
    say(`Closed ${need(campaign, 'a campaign')}; ${closeCampaign(db, campaign)} unsent message(s) dropped.`);
  },

  sync: (db, _, flags) => syncAppRecords(db, flags.env),

  purge(db, _, flags) {
    const old = purgeOldContacts(db, { apply: flags.apply });
    for (const row of old) say(`  ${row.id}  ${row.club_name}`);
    say(`${old.length} contact(s) past the retention period${flags.apply ? ' deleted' : '; nothing deleted, add --apply'}.`);
  },

  backup: (db) => say(`Copied to ${backupLedger(db, ledgerPath())}`),
};

async function main() {
  const { values: flags, positionals } = parseArgs({ options: OPTIONS, allowPositionals: true });
  const [name, ...args] = positionals;
  if (flags.help || !name || name === 'help') return say(HELP);
  const command = Object.hasOwn(commands, name) ? commands[name] : null;
  if (!command) throw new Error(`No command "${name}". See "npm run outreach -- help".`);
  const db = openLedger(ledgerPath(), { onBackup: (file) => say(`The ledger gets a newer shape. The one from before is kept at ${file}\n`) });
  try {
    await command(db, args, flags);
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error(plainly(error?.message || String(error)));
  process.exitCode = 1;
});
