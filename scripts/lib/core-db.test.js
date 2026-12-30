// Oracle for #244: loading a snapshot into the D1 schema in memory (AC-7) and `find` (AC-8).
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { account, member, paidClub, healthyWorld, snapshotOf } from './core-fixtures.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** The module, or {} while it does not exist yet, so each test fails on its own assertion. */
async function load(file) {
  return existsSync(join(here, file)) ? import(`./${file}`) : {};
}
const { openCoreDb, loadSnapshot, find } = await load('core-db.mjs');

const TABLES = ['users', 'contacts', 'stripe_customers', 'subscriptions', 'grants', 'clubs', 'club_members'];

/** Every row of every core table, in a stable order. */
function dump(db) {
  return Object.fromEntries(
    TABLES.map((table) => [table, db.prepare(`SELECT * FROM ${table}`).all().map((row) => JSON.stringify({ ...row })).sort()])
  );
}
const rows = (db, sql, ...params) => db.prepare(sql).all(...params).map((row) => ({ ...row }));

/** The healthy world plus records that each break one rule of the schema. */
function brokenWorld() {
  const world = healthyWorld();
  const second = paidClub({
    clubId: 'club_two',
    code: 'NRTH4G7HJK',
    uid: 'u_two',
    customerId: 'cus_two',
    subscriptionId: 'sub_two',
    email: 'olivia.two@example.com',
    billingEmail: 'treasurer@north.example',
  });
  return {
    ...world.records,
    ...second.records,
    // u_member is already live in club_ok: one live membership per account.
    ...member('club_two', 'u_member', { index: false }),
    // A member row for a club that has no record.
    ...member('club_gone', 'u_free', { index: false }),
    // Not JSON at all.
    'club:club_broken': '{not json',
    // The same code as club_ok.
    'club:club_twin': JSON.stringify({ name: 'Twin', code: 'DTSP7K2QM9', plan: 'pro', status: 'active', ownerUid: null, createdAt: 1 }),
    ...account('u_extra'),
  };
}

describe('loadSnapshot (AC-7)', () => {
  it('fills the core tables from the KV records', () => {
    const db = openCoreDb();
    const { problems } = loadSnapshot(db, snapshotOf(healthyWorld().records));
    expect(problems).toEqual([]);

    expect(rows(db, 'SELECT id, code, owner_uid, stripe_customer_id, status FROM clubs')).toEqual([
      { id: 'club_ok', code: 'DTSP7K2QM9', owner_uid: 'u_ok', stripe_customer_id: 'cus_ok', status: 'active' },
    ]);
    const members = rows(db, 'SELECT zoom_uid, role, blocked_at FROM club_members WHERE club_id = ? ORDER BY zoom_uid', 'club_ok');
    expect(members.map((row) => [row.zoom_uid, row.role, row.blocked_at === null])).toEqual([
      ['u_blocked', null, false],
      ['u_member', 'member', true],
      ['u_ok', 'admin', true],
    ]);
    expect(rows(db, 'SELECT stripe_subscription_id, stripe_customer_id, zoom_uid, status FROM subscriptions ORDER BY 1')).toEqual([
      { stripe_subscription_id: 'sub_ok', stripe_customer_id: 'cus_ok', zoom_uid: 'u_ok', status: 'active' },
      { stripe_subscription_id: 'sub_solo', stripe_customer_id: 'cus_solo', zoom_uid: 'u_solo', status: 'active' },
    ]);
    expect(rows(db, 'SELECT stripe_customer_id, zoom_uid FROM stripe_customers ORDER BY 1')).toEqual([
      { stripe_customer_id: 'cus_ok', zoom_uid: 'u_ok' },
      { stripe_customer_id: 'cus_solo', zoom_uid: 'u_solo' },
    ]);
    expect(rows(db, 'SELECT zoom_uid, email FROM contacts WHERE zoom_uid = ?', 'u_ok')).toEqual([{ zoom_uid: 'u_ok', email: 'olivia.owner@example.com' }]);
    expect(rows(db, 'SELECT zoom_uid, reason FROM grants')).toEqual([{ zoom_uid: 'u_comp', reason: 'tester' }]);
    expect(rows(db, 'SELECT zoom_uid FROM users ORDER BY 1').map((row) => row.zoom_uid)).toEqual(
      expect.arrayContaining(['u_blocked', 'u_comp', 'u_free', 'u_member', 'u_ok', 'u_solo'])
    );
  });

  it('gives the same rows when the same snapshot is loaded twice', () => {
    const db = openCoreDb();
    const snapshot = snapshotOf(brokenWorld());
    loadSnapshot(db, snapshot);
    const first = dump(db);
    loadSnapshot(db, snapshot);
    expect(dump(db)).toEqual(first);
    expect(first.clubs.length).toBeGreaterThan(0);
  });

  it('reports each record that breaks a rule with its key and the rule, and loads the rest', () => {
    const db = openCoreDb();
    const { problems } = loadSnapshot(db, snapshotOf(brokenWorld()));
    const keys = problems.map((problem) => problem.key);

    for (const problem of problems) {
      expect(typeof problem.rule, problem.key).toBe('string');
      expect(problem.rule.trim(), problem.key).not.toBe('');
    }
    expect(keys).toContain('club:club_broken');
    expect(keys).toContain('club-member:club_gone:zoom:u_free');

    const memberRows = ['club-member:club_ok:zoom:u_member', 'club-member:club_two:zoom:u_member'];
    expect(keys.filter((key) => memberRows.includes(key))).toHaveLength(1);
    expect(rows(db, 'SELECT club_id FROM club_members WHERE zoom_uid = ? AND blocked_at IS NULL', 'u_member')).toHaveLength(1);

    expect(keys.filter((key) => key === 'club:club_ok' || key === 'club:club_twin')).toHaveLength(1);
    expect(rows(db, 'SELECT id FROM clubs WHERE code = ?', 'DTSP7K2QM9')).toHaveLength(1);

    // The rest is all there.
    expect(rows(db, 'SELECT id FROM clubs WHERE id = ?', 'club_two')).toHaveLength(1);
    expect(rows(db, 'SELECT zoom_uid FROM club_members WHERE club_id = ? AND zoom_uid = ?', 'club_two', 'u_two')).toHaveLength(1);
    expect(rows(db, 'SELECT stripe_subscription_id FROM subscriptions ORDER BY 1').map((row) => row.stripe_subscription_id)).toEqual(['sub_ok', 'sub_solo', 'sub_two']);
    expect(rows(db, 'SELECT zoom_uid FROM users WHERE zoom_uid = ?', 'u_extra')).toHaveLength(1);
  });
});

describe('find (AC-8)', () => {
  const db = openCoreDb?.();
  if (db) loadSnapshot(db, snapshotOf(healthyWorld().records));

  it('finds the same account by Zoom user ID, email in any case, Stripe customer or subscription', () => {
    const byUid = find(db, 'u_ok');
    expect(byUid).not.toBeNull();
    const text = JSON.stringify(byUid);
    for (const id of ['u_ok', 'club_ok', 'cus_ok', 'sub_ok']) expect(text).toContain(id);

    expect(find(db, 'OLIVIA.Owner@Example.com')).toEqual(byUid);
    expect(find(db, 'cus_ok')).toEqual(byUid);
    expect(find(db, 'sub_ok')).toEqual(byUid);
  });

  it('finds the same club, with its owner account, by club ID or code', () => {
    const byId = find(db, 'club_ok');
    expect(byId).not.toBeNull();
    const text = JSON.stringify(byId);
    for (const id of ['club_ok', 'u_ok']) expect(text).toContain(id);
    expect(find(db, 'DTSP7K2QM9')).toEqual(byId);
  });

  it('finds nothing for something that matches nothing', () => {
    expect(find(db, 'nobody@example.com')).toBeNull();
    expect(find(db, 'u_nobody')).toBeNull();
    expect(find(db, 'cus_nobody')).toBeNull();
  });
});
