/**
 * Every key prefix the Worker writes to the PROFILES namespace, and what each
 * one is (#244): what it is for, where the truth is, how long it is kept, what
 * deletes it, and whether `npm run data -- backup` copies it.
 *
 * Keys that live two days or less (sign-in hand-offs, magic links, open polls,
 * AI counters, a checkout lock) are left out of backups: by the time a backup
 * could be restored they would have expired anyway. A key under a prefix this
 * list doesn't know is backed up and reported, so a new prefix is noticed.
 *
 * docs/DATA.md has one row per prefix here; kv-keys.test.js holds the two to
 * each other.
 */

const SELF = 'this key';
const KEPT = 'until deleted';

export const KV_PREFIXES = Object.freeze([
  // The account and what it chose.
  { prefix: 'profile:zoom:', purpose: 'synced timer settings', sourceOfTruth: SELF, kept: KEPT, deletedBy: 'uninstall with "don\'t keep my data" (purgeUserData)', backup: true },
  { prefix: 'contact:zoom:', purpose: 'Zoom account email and name', sourceOfTruth: 'Zoom users/me, copied here', kept: KEPT, deletedBy: 'uninstall with "don\'t keep my data" (purgeUserData)', backup: true },
  { prefix: 'move:zoom:', purpose: 'settings copy for the move to the new address', sourceOfTruth: 'profile:zoom:', kept: '120 days after its last write', deletedBy: 'KV expiry; purgeUserData', backup: true },
  { prefix: 'seen:zoom:', purpose: 'first time the account opened the app', sourceOfTruth: SELF, kept: KEPT, deletedBy: 'nothing', backup: true },
  { prefix: 'optin:zoom:', purpose: 'yes to email updates', sourceOfTruth: SELF, kept: KEPT, deletedBy: 'purgeUserData', backup: true },
  { prefix: 'optout:zoom:', purpose: 'unsubscribed from announcement emails', sourceOfTruth: SELF, kept: KEPT, deletedBy: 'opting in again; purgeUserData', backup: true },
  { prefix: 'maillog:zoom:', purpose: 'which announcements were sent', sourceOfTruth: 'Resend, summarised here', kept: KEPT, deletedBy: 'purgeUserData', backup: true },

  // Billing.
  { prefix: 'entitlement:zoom:', purpose: 'Pro record projected from the Stripe subscription', sourceOfTruth: 'Stripe', kept: KEPT, deletedBy: 'nothing (billing record)', backup: true },
  { prefix: 'grant:zoom:', purpose: 'Pro given by hand', sourceOfTruth: SELF, kept: 'until its exp, or until deleted', deletedBy: 'by hand', backup: true },
  { prefix: 'stripe:customer:', purpose: 'Stripe customer to Zoom user', sourceOfTruth: 'Stripe metadata', kept: KEPT, deletedBy: 'nothing (billing record)', backup: true },
  { prefix: 'stripe:customer-by-uid:zoom:', purpose: 'Zoom user to Stripe customer', sourceOfTruth: 'Stripe metadata', kept: KEPT, deletedBy: 'nothing (billing record)', backup: true },
  { prefix: 'stripe:event:', purpose: 'webhook events already handled', sourceOfTruth: SELF, kept: '30 days', deletedBy: 'KV expiry', backup: true },
  { prefix: 'bmc:', purpose: 'a Buy Me a Coffee payment: amount, currency, events; nothing about the supporter', sourceOfTruth: 'Buy Me a Coffee', kept: KEPT, deletedBy: 'nothing', backup: true },

  // Clubs.
  { prefix: 'club:', purpose: 'club record: name, code, plan, owner, kit', sourceOfTruth: SELF, kept: KEPT, deletedBy: 'nothing', backup: true },
  { prefix: 'club-by-code:', purpose: 'join code to club', sourceOfTruth: 'club:', kept: 'until the code is rotated', deletedBy: 'code rotation', backup: true },
  { prefix: 'club-by-customer:', purpose: 'Stripe customer to club', sourceOfTruth: 'club:', kept: KEPT, deletedBy: 'nothing', backup: true },
  { prefix: 'club-by-email:', purpose: 'billing address to club (magic link)', sourceOfTruth: 'club:', kept: KEPT, deletedBy: 'nothing', backup: true },
  { prefix: 'club-pending:', purpose: 'a paid checkout whose club could not be made', sourceOfTruth: 'Stripe checkout', kept: 'until the club is made', deletedBy: 'club creation', backup: true },
  { prefix: 'club-creating:', purpose: 'lock while checkout makes a club', sourceOfTruth: SELF, kept: '60 seconds', deletedBy: 'KV expiry; club creation', backup: false },
  { prefix: 'club-member:', purpose: 'member row: role, display name, or a block', sourceOfTruth: SELF, kept: 'until the member leaves or is removed', deletedBy: 'leaving, removal, unblocking', backup: true },
  { prefix: 'club-of:zoom:', purpose: 'the club an account is in', sourceOfTruth: 'club-member:', kept: 'until the member leaves or is removed', deletedBy: 'leaving, removal; a stale pointer when read', backup: true },
  { prefix: 'club-presets:', purpose: "club's published timing presets", sourceOfTruth: SELF, kept: KEPT, deletedBy: 'nothing', backup: true },
  { prefix: 'club-cards:', purpose: "club's published card set", sourceOfTruth: SELF, kept: KEPT, deletedBy: 'resetting the club cards', backup: true },
  { prefix: 'club-poll-template:', purpose: "club's default poll", sourceOfTruth: SELF, kept: KEPT, deletedBy: 'nothing', backup: true },
  { prefix: 'club-magic:', purpose: 'club console magic-link token', sourceOfTruth: SELF, kept: '15 minutes', deletedBy: 'KV expiry; use', backup: false },
  { prefix: 'auth-handoff:', purpose: 'web sign-in hand-off', sourceOfTruth: SELF, kept: '60 seconds', deletedBy: 'KV expiry; use', backup: false },
  { prefix: 'agenda-ai:', purpose: 'AI agenda reads per account per day', sourceOfTruth: SELF, kept: '2 days', deletedBy: 'KV expiry', backup: false },

  // The meeting archive and sharing.
  { prefix: 'meeting:', purpose: 'club meeting report (list fields in metadata)', sourceOfTruth: SELF, kept: KEPT, deletedBy: 'nothing', backup: true },
  { prefix: 'speech:', purpose: 'one speech of a club meeting', sourceOfTruth: SELF, kept: KEPT, deletedBy: 'merging into its meeting record', backup: true },
  { prefix: 'poll:', purpose: 'poll results of a club meeting', sourceOfTruth: SELF, kept: KEPT, deletedBy: 'nothing', backup: true },
  { prefix: 'report-share:', purpose: 'shared report link to its meeting', sourceOfTruth: SELF, kept: KEPT, deletedBy: 'nothing', backup: true },
  { prefix: 'report-share-by-meeting:', purpose: "meeting to its shared link", sourceOfTruth: 'report-share:', kept: KEPT, deletedBy: 'nothing', backup: true },

  // Live polls.
  { prefix: 'poll-by-mid:', purpose: 'open poll of a Zoom meeting', sourceOfTruth: 'POLL_ROOM Durable Object', kept: 'the poll, 24 hours at most', deletedBy: 'KV expiry; closing the poll', backup: false },
  { prefix: 'zoom-poll-by-meeting:', purpose: 'Zoom poll of a meeting', sourceOfTruth: 'Zoom', kept: '1 day', deletedBy: 'KV expiry', backup: false },
  { prefix: 'zoom-polls-of:', purpose: "an account's open Zoom polls", sourceOfTruth: 'Zoom', kept: '1 day', deletedBy: 'KV expiry; closing them', backup: false },
]);

// Longest first, so a prefix that begins with another one wins.
const BY_LENGTH = [...KV_PREFIXES].sort((a, b) => b.prefix.length - a.prefix.length);

/** The entry for a key's longest matching prefix, or null for one this list doesn't know. */
export function prefixOf(key) {
  return BY_LENGTH.find((entry) => key.startsWith(entry.prefix)) ?? null;
}
