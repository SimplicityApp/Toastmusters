/** A ledger in memory with made-up clubs, for the tests beside this file. */

import { openLedger } from './db.mjs';
import { addContact, setBasis, setSetting, upsertClub } from './ledger.mjs';

export const NOW = new Date('2026-12-22T15:00:00Z');
export const daysAgo = (days, from = NOW) => new Date(from.getTime() - days * 86_400_000);
export const dateOf = (date) => date.toISOString().slice(0, 10);

export function testLedger() {
  const db = openLedger(':memory:');
  setSetting(db, 'sender_name', 'Sam Sender');
  setSetting(db, 'business_name', 'Example Inc.');
  setSetting(db, 'postal_address', '1 Main St, Montreal QC H1H 1H1, Canada');
  setSetting(db, 'sender_address', 'sam@example.com');
  setSetting(db, 'cold_sender_address', 'sam@outreach.example');
  return db;
}

/** A club that uses the timer and, unless told otherwise, agreed to be named. */
export function referenceClub(db, fields = {}) {
  return upsertClub(db, {
    name: 'Harbour Lights Toastmasters', city: 'Montreal', country: 'CA', district: '61', division: 'G', area: '5', languages: 'en',
    format: 'hybrid', usage: 'active', reference_status: 'approved', reference_note: 'yes by email from the president', reference_on: '2026-12-01',
    ...fields,
  }, { now: NOW }).id;
}

/** A club nobody has written to, with an address that may be written to. */
export function coldClub(db, name, fields = {}, { basis = 'published' } = {}) {
  const { id } = upsertClub(db, {
    name, city: 'Laval', country: 'CA', district: '61', division: 'G', area: '5', languages: 'en', format: 'online', meeting: 'Tue 19:00',
    verified_on: dateOf(daysAgo(5)), ...fields,
  }, { now: NOW });
  const slug = name.toLowerCase().replace(/[^a-z]+/g, '-');
  const contact = addContact(db, id, { kind: 'club_inbox', address: `info@${slug}.example`, source: `https://${slug}.example/contact` }, NOW);
  if (basis) setBasis(db, contact.id, { basis, note: 'seen on the page', on: dateOf(daysAgo(5)) });
  return id;
}

export const STEPS = [
  { subject: 'Timing', body: '{hook}\n\n{reference} uses the timer.\n\n{link}\n\n{sender}' },
  { subject: 'Re: Timing', body: 'A short follow-up.\n\n{sender}' },
];
export const HOOK = 'Your site says the club is looking for a timer for its spring contest.';
