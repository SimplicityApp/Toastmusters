/**
 * The KV snapshot loaded into the core schema (db/migrations/0001_core.sql), in
 * memory, for `npm run data -- find` and `reconcile` (#244). Nothing is written
 * to disk, so no readable copy of the data is left behind.
 *
 * Loading is also the schema's first test on real data: a record that breaks a
 * rule (bad JSON, a member of a club that doesn't exist, a second live
 * membership, a code two clubs share) is reported with its key and the rule,
 * and everything else still loads. Records are read in key order, so the same
 * snapshot always gives the same rows and the same report.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { normalizeCode } from '../../worker/club-admin.js';

const SCHEMA = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'db', 'migrations', '0001_core.sql');

// Children before parents, for clearing.
const TABLES = ['club_members', 'clubs', 'grants', 'subscriptions', 'stripe_customers', 'contacts', 'users'];

/** A new in-memory database with the core schema. */
export function openCoreDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(readFileSync(SCHEMA, 'utf8'));
  return db;
}

/** A KV value: parsed JSON, or the string itself (index keys hold bare IDs). */
export function parseValue(value) {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const str = (value) => (typeof value === 'string' && value ? value : null);
const bool = (value) => (value ? 1 : 0);

/** SQLite's error as the rule it enforces. */
function ruleOf(error) {
  const message = String(error?.message ?? error);
  const unique = message.match(/UNIQUE constraint failed: ([\w., ]+)/);
  if (unique) {
    return unique[1].includes('club_members.zoom_uid') ? 'an account is live in one club at a time' : `${unique[1].trim()} is unique`;
  }
  if (/FOREIGN KEY/.test(message)) return 'refers to a record that does not exist';
  if (/CHECK constraint/.test(message)) return `breaks a check: ${message.replace(/^.*CHECK constraint failed: /, '')}`;
  return message;
}

/** How each core prefix becomes rows. Each returns [sql, params] pairs, or throws a rule. */
const LOADERS = [
  ['seen:zoom:', (uid, record) => [['INSERT INTO users (zoom_uid, first_seen) VALUES (?, ?) ON CONFLICT (zoom_uid) DO UPDATE SET first_seen = excluded.first_seen', [uid, num(record?.firstSeen)]]]],
  ['contact:zoom:', (uid, record) => [
    user(uid),
    ['INSERT INTO contacts (zoom_uid, email, first_name, last_name, updated_at) VALUES (?, ?, ?, ?, ?)',
      [uid, str(record?.email), str(record?.firstName), str(record?.lastName), num(record?.updatedAt)]],
  ]],
  ['stripe:customer:', (customerId, uid) => {
    if (!str(uid)) throw new Error('names no Zoom user');
    return [user(uid), ['INSERT INTO stripe_customers (stripe_customer_id, zoom_uid) VALUES (?, ?)', [customerId, uid]]];
  }],
  ['entitlement:zoom:', (uid, record) => {
    if (!str(record?.stripeSubscriptionId)) throw new Error('names no Stripe subscription');
    if (!str(record?.status)) throw new Error('has no status');
    return [
      user(uid),
      ['INSERT INTO subscriptions (stripe_subscription_id, stripe_customer_id, zoom_uid, status, price_lookup_key, current_period_end, cancel_at_period_end, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [record.stripeSubscriptionId, str(record.stripeCustomerId), uid, record.status, str(record.priceLookupKey), num(record.currentPeriodEnd), bool(record.cancelAtPeriodEnd), num(record.updatedAt)]],
    ];
  }],
  ['grant:zoom:', (uid, record) => [user(uid), ['INSERT INTO grants (zoom_uid, reason, expires_at) VALUES (?, ?, ?)', [uid, str(record?.reason), num(record?.exp)]]]],
  ['club:', (clubId, record) => {
    if (!str(record?.code)) throw new Error('has no code');
    return [
      ['INSERT INTO clubs (id, name, code, owner_uid, stripe_customer_id, billing_email, plan, status, current_period_end, cancel_at_period_end, timezone, version, kit_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [clubId, str(record.name), record.code, str(record.ownerUid), str(record.stripeCustomerId), str(record.billingEmail), str(record.plan), str(record.status),
          num(record.currentPeriodEnd), bool(record.cancelAtPeriodEnd), str(record.timezone), num(record.ver), record.kit == null ? null : JSON.stringify(record.kit), num(record.createdAt)]],
    ];
  }],
  ['club-member:', (rest, record) => {
    const match = rest.match(/^(.+):zoom:(.+)$/);
    if (!match) throw new Error('key is not club-member:<club>:zoom:<uid>');
    // A legacy revoked row counts as no row at all (worker/club-admin.js isLiveMember).
    if (record?.revokedAt) return [];
    const [, clubId, uid] = match;
    const blockedAt = record?.blockedAt ? num(record.blockedAt) ?? Date.parse(record.blockedAt) : null;
    const role = blockedAt ? null : ['admin', 'editor'].includes(record?.role) ? record.role : 'member';
    return [
      user(uid),
      ['INSERT INTO club_members (club_id, zoom_uid, role, display_name, added_at, blocked_at, blocked_by_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [clubId, uid, role, str(record?.displayName), num(record?.addedAt), blockedAt, record?.blockedBy == null ? null : JSON.stringify(record.blockedBy)]],
    ];
  }],
];

// Parents first, so a child finds what it refers to.
const ORDER = ['seen:zoom:', 'contact:zoom:', 'stripe:customer:', 'stripe:customer-by-uid:zoom:', 'entitlement:zoom:', 'grant:zoom:', 'club:', 'club-member:'];

function user(uid) {
  return ['INSERT INTO users (zoom_uid) VALUES (?) ON CONFLICT (zoom_uid) DO NOTHING', [uid]];
}

/**
 * Replace the core tables' rows with those the snapshot holds.
 *
 * @param {DatabaseSync} db - from openCoreDb
 * @param {{entries: Array<{key: string, value: string}>}} snapshot
 * @returns {{problems: Array<{key: string, rule: string}>}}
 */
export function loadSnapshot(db, snapshot) {
  const problems = [];
  const byPrefix = new Map(ORDER.map((prefix) => [prefix, []]));
  for (const entry of [...snapshot.entries].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
    const prefix = ORDER.find((candidate) => entry.key.startsWith(candidate));
    if (prefix) byPrefix.get(prefix).push(entry);
  }

  db.exec('BEGIN');
  try {
    for (const table of TABLES) db.exec(`DELETE FROM ${table}`);
    for (const prefix of ORDER) {
      for (const { key, value } of byPrefix.get(prefix)) {
        try {
          // The customer link the other way round adds only what the forward one lacks;
          // `reconcile` reports links that disagree.
          const statements = prefix === 'stripe:customer-by-uid:zoom:' ? backLink(db, key.slice(prefix.length), value) : rowsFor(prefix, key, value);
          db.exec('SAVEPOINT record');
          try {
            for (const [sql, params] of statements) db.prepare(sql).run(...params);
            db.exec('RELEASE record');
          } catch (error) {
            db.exec('ROLLBACK TO record');
            db.exec('RELEASE record');
            throw error;
          }
        } catch (error) {
          problems.push({ key, rule: ruleOf(error) });
        }
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { problems };
}

function rowsFor(prefix, key, value) {
  const record = parseValue(value);
  const isJson = prefix !== 'stripe:customer:';
  if (isJson && (record === null || typeof record !== 'object')) throw new Error('the value must be a JSON object');
  const load = LOADERS.find(([candidate]) => candidate === prefix)[1];
  return load(key.slice(prefix.length), record);
}

function backLink(db, uid, customerId) {
  if (!str(customerId)) throw new Error('names no Stripe customer');
  if (db.prepare('SELECT 1 FROM stripe_customers WHERE stripe_customer_id = ?').get(customerId)) return [];
  return [user(uid), ['INSERT INTO stripe_customers (stripe_customer_id, zoom_uid) VALUES (?, ?)', [customerId, uid]]];
}

const all = (db, sql, ...params) => db.prepare(sql).all(...params).map((row) => ({ ...row }));
const sorted = (set) => [...set].sort();

/** One account and what hangs off it. */
function accountOf(db, uid) {
  const user = db.prepare('SELECT zoom_uid, first_seen FROM users WHERE zoom_uid = ?').get(uid);
  const contact = db.prepare('SELECT email, first_name, last_name, updated_at FROM contacts WHERE zoom_uid = ?').get(uid);
  const grant = db.prepare('SELECT reason, expires_at FROM grants WHERE zoom_uid = ?').get(uid);
  return {
    uid,
    firstSeen: user?.first_seen ?? null,
    contact: contact ? { ...contact } : null,
    stripeCustomers: all(db, 'SELECT stripe_customer_id FROM stripe_customers WHERE zoom_uid = ? ORDER BY 1', uid).map((row) => row.stripe_customer_id),
    subscriptions: all(db, 'SELECT * FROM subscriptions WHERE zoom_uid = ? ORDER BY 1', uid),
    grant: grant ? { ...grant } : null,
    memberships: all(db, 'SELECT club_id, role, display_name, added_at, blocked_at FROM club_members WHERE zoom_uid = ? ORDER BY 1', uid),
  };
}

/** One club and its members. */
function clubOf(db, clubId) {
  const club = db.prepare('SELECT * FROM clubs WHERE id = ?').get(clubId);
  return {
    ...club,
    members: all(db, 'SELECT zoom_uid, role, display_name, added_at, blocked_at FROM club_members WHERE club_id = ? ORDER BY 2, 1', clubId),
  };
}

/**
 * Everything about whatever `text` names: a Zoom user ID, an email (any case),
 * a club ID or code, a Stripe customer or subscription. The accounts it names,
 * the owners of the clubs it names, and the clubs those accounts are in or own,
 * so the same account comes back whichever of its IDs was given.
 *
 * @returns {{accounts: Object[], clubs: Object[]}|null} null when nothing matches
 */
export function find(db, text) {
  const needle = String(text ?? '').trim();
  if (!needle) return null;
  const uids = new Set();
  const clubIds = new Set();
  const addUids = (rows) => rows.forEach((row) => row.zoom_uid && uids.add(row.zoom_uid));
  const addClubs = (rows) => rows.forEach((row) => clubIds.add(row.id));

  addUids(all(db, 'SELECT zoom_uid FROM users WHERE zoom_uid = ?', needle));
  addUids(all(db, 'SELECT zoom_uid FROM contacts WHERE lower(email) = lower(?)', needle));
  addUids(all(db, 'SELECT zoom_uid FROM stripe_customers WHERE stripe_customer_id = ?', needle));
  addUids(all(db, 'SELECT zoom_uid FROM subscriptions WHERE stripe_subscription_id = ?', needle));
  addClubs(all(db, 'SELECT id FROM clubs WHERE id = ? OR stripe_customer_id = ? OR lower(billing_email) = lower(?)', needle, needle, needle));
  // As stored, or as typed: lower case, with the dash, with O for 0.
  addClubs(all(db, 'SELECT id FROM clubs WHERE code IN (?, ?)', needle.toUpperCase(), normalizeCode(needle)));

  for (const clubId of [...clubIds]) addUids(all(db, 'SELECT owner_uid AS zoom_uid FROM clubs WHERE id = ?', clubId));
  for (const uid of uids) {
    addClubs(all(db, 'SELECT club_id AS id FROM club_members WHERE zoom_uid = ?', uid));
    addClubs(all(db, 'SELECT id FROM clubs WHERE owner_uid = ?', uid));
  }

  if (!uids.size && !clubIds.size) return null;
  return {
    accounts: sorted(uids).map((uid) => accountOf(db, uid)),
    clubs: sorted(clubIds).map((clubId) => clubOf(db, clubId)),
  };
}
