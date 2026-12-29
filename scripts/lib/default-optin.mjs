import { isEmailish } from '../../worker/email.js';
import { OPT_IN_PREFIX, defaultOptIn } from '../../worker/unsubscribe.js';

/**
 * Who gets the default email yes written for them: every stored contact with a
 * usable address and neither a yes nor an opt-out. An opt-out always wins, and
 * one with a `reason` (a spam complaint or a dead address from Resend) is an
 * opt-out too, so nobody who said no or was reported is touched.
 *
 * @param {{contacts: {uid: string, record: Object|null}[], optIns: Set<string>, optOuts: Set<string>}} audience - from loadAudience
 * @param {number} now
 * @returns {{writes: {key: string, value: string}[], counts: Object}}
 */
export function planDefaultOptIns({ contacts, optIns, optOuts }, now) {
  const counts = { contacts: contacts.length, noAddress: 0, alreadyYes: 0, optedOut: 0, toWrite: 0 };
  const writes = [];
  for (const { uid, record } of contacts) {
    if (!isEmailish(record?.email)) counts.noAddress += 1;
    else if (optOuts.has(uid)) counts.optedOut += 1;
    else if (optIns.has(uid)) counts.alreadyYes += 1;
    else writes.push({ key: `${OPT_IN_PREFIX}${uid}`, value: JSON.stringify(defaultOptIn(now)) });
  }
  counts.toWrite = writes.length;
  return { writes, counts };
}
