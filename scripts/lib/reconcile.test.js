// Oracle for #244, AC-9: `reconcile` reports each disagreement inside KV, and between KV and
// Stripe, once, with both sides, by ID only. Made-up KV and Stripe data (core-fixtures.mjs):
// each scenario is a world in which everything agrees except one thing, under IDs of its own.
import { describe, it, expect, beforeAll } from 'vitest';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DAY,
  NOW,
  PERIOD_END,
  PERSONAL,
  account,
  customerLinks,
  entitlement,
  member,
  paidClub,
  paidSolo,
  healthyWorld,
  snapshotOf,
  stripeSubscription,
} from './core-fixtures.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** The module, or {} while it does not exist yet, so each test fails on its own assertion. */
async function load(file) {
  return existsSync(join(here, file)) ? import(`./${file}`) : {};
}
const { reconcile, formatReconcile } = await load('reconcile.mjs');

/** A paid club whose IDs all end in `name`, so its findings can be picked out. */
let codes = 0;
const clubOf = (name, extra = {}) =>
  paidClub({
    clubId: `club_${name}`,
    // A valid club code (Crockford base32), different for each club.
    code: `CLUB${String((codes += 1)).padStart(6, '0')}`,
    uid: `u_${name}`,
    customerId: `cus_${name}`,
    subscriptionId: `sub_${name}`,
    email: `olivia.${name}@example.com`,
    billingEmail: `treasurer.${name}@club.example`,
    ...extra,
  });

/** Build every scenario on top of the healthy world. */
function brokenWorld() {
  const healthy = healthyWorld();
  const records = { ...healthy.records };
  const stripe = [...healthy.stripe];
  const add = ({ records: more, stripe: subs = [] }) => {
    Object.assign(records, more);
    stripe.push(...subs);
  };

  // 1. Customer ↔ user: the customer names the user, the user names no customer.
  add({ records: { ...account('u_link'), [`stripe:customer:cus_link`]: 'u_link' } });

  // 2. Club ↔ code: the code index is missing.
  add(clubOf('codeidx'));
  delete records[`club-by-code:${records['club:club_codeidx'].code}`];

  // 3. Club ↔ customer: the customer index is missing.
  const byCustomer = clubOf('custidx');
  add(byCustomer);
  delete records['club-by-customer:cus_custidx'];

  // 4. Club ↔ billing email: the email index is missing.
  const byEmail = clubOf('mailidx');
  add(byEmail);
  delete records['club-by-email:treasurer.mailidx@club.example'];

  // 5. Live member row ↔ club-of, both ways: a live row with no pointer, a pointer with no row.
  add(clubOf('ptr'));
  add({ records: { ...account('u_nopointer'), ...member('club_ptr', 'u_nopointer', { index: false }) } });
  add({ records: { ...account('u_norow'), 'club-of:zoom:u_norow': { clubId: 'club_ptr', at: NOW - DAY } } });

  // 6. An account live in two clubs.
  add(clubOf('twoa'));
  add(clubOf('twob'));
  add({ records: { ...account('u_twice'), ...member('club_twoa', 'u_twice'), ...member('club_twob', 'u_twice', { index: false }) } });

  // 7. An owner without a member row.
  add(clubOf('noowner'));
  delete records['club-member:club_noowner:zoom:u_noowner'];
  delete records['club-of:zoom:u_noowner'];

  // 8. A club whose plan differs from its buyer's: the buyer's subscription ended, the club says active.
  const lapsed = clubOf('lapsed', { status: 'canceled', periodEnd: NOW - 10 * DAY });
  add(lapsed);
  records['club:club_lapsed'] = { ...records['club:club_lapsed'], status: 'active', currentPeriodEnd: PERIOD_END };

  // 9. A payment still waiting for a club.
  add(paidSolo({ uid: 'u_wait', customerId: 'cus_wait', subscriptionId: 'sub_wait' }));
  records['club-pending:cus_wait'] = { uid: 'u_wait', clubName: 'Waiting Club', email: 'payer@wait.example', stripeCustomerId: 'cus_wait', paidAt: NOW - 2 * DAY };

  // 10. A live Stripe subscription with no Pro record.
  add({
    records: { ...account('u_orphan'), ...customerLinks('u_orphan', 'cus_orphan') },
    stripe: [stripeSubscription('sub_orphan', 'cus_orphan', 'u_orphan')],
  });

  // 11. A Pro record that isn't the customer's live subscription: Stripe has never heard of it.
  add({ records: { ...account('u_ghost'), ...customerLinks('u_ghost', 'cus_ghost'), ...entitlement('u_ghost', 'cus_ghost', 'sub_ghost') } });

  // 12a. A different status: KV says past_due, Stripe says active.
  const status = paidSolo({ uid: 'u_status', customerId: 'cus_status', subscriptionId: 'sub_status' });
  add({ records: { ...status.records, ...entitlement('u_status', 'cus_status', 'sub_status', { status: 'past_due' }) }, stripe: status.stripe });

  // 12b. A different end date: Stripe renewed a day later than KV recorded.
  const ends = paidSolo({ uid: 'u_ends', customerId: 'cus_ends', subscriptionId: 'sub_ends' });
  add({ records: ends.records, stripe: [stripeSubscription('sub_ends', 'cus_ends', 'u_ends', { periodEnd: PERIOD_END + DAY })] });

  // 13. A customer with two live subscriptions.
  const twoSubs = paidSolo({ uid: 'u_twosubs', customerId: 'cus_twosubs', subscriptionId: 'sub_twosubs_b' });
  add(twoSubs);
  stripe.push(stripeSubscription('sub_twosubs_a', 'cus_twosubs', 'u_twosubs'));

  return { snapshot: snapshotOf(records), stripe };
}

const about = (findings, ...ids) =>
  findings.filter((finding) => {
    const text = JSON.stringify(finding);
    return ids.every((id) => new RegExp(`\\b${id}\\b`).test(text));
  });

describe('reconcile (AC-9)', () => {
  it('finds nothing when everything agrees, in KV and with Stripe', async () => {
    const { records, stripe } = healthyWorld();
    const result = await reconcile(snapshotOf(records), { stripeSubscriptions: stripe });
    expect(result.findings).toEqual([]);
    expect(result.stripeChecked).toBe(true);
  });

  describe('inside KV', () => {
    let findings = [];
    beforeAll(async () => {
      const { snapshot, stripe } = brokenWorld();
      findings = (await reconcile?.(snapshot, { stripeSubscriptions: stripe }))?.findings ?? [];
    });

    it('a customer that names a user who names no customer: once, with both sides', () => {
      expect(about(findings, 'cus_link')).toHaveLength(1);
      expect(about(findings, 'cus_link', 'u_link')).toHaveLength(1);
    });

    it('a club whose code index is missing: once', () => {
      expect(about(findings, 'club_codeidx')).toHaveLength(1);
    });

    it('a club whose customer index is missing: once, with both sides', () => {
      expect(about(findings, 'club_custidx')).toHaveLength(1);
      expect(about(findings, 'club_custidx', 'cus_custidx')).toHaveLength(1);
    });

    it('a club whose billing email index is missing: once', () => {
      expect(about(findings, 'club_mailidx')).toHaveLength(1);
    });

    it('a live member row with no club-of pointer, and a pointer with no live row: once each', () => {
      expect(about(findings, 'u_nopointer')).toHaveLength(1);
      expect(about(findings, 'u_nopointer', 'club_ptr')).toHaveLength(1);
      expect(about(findings, 'u_norow')).toHaveLength(1);
      expect(about(findings, 'u_norow', 'club_ptr')).toHaveLength(1);
    });

    it('an account live in two clubs, naming both', () => {
      expect(about(findings, 'u_twice', 'club_twoa', 'club_twob').length).toBeGreaterThanOrEqual(1);
    });

    it('an owner without a member row: once, with both sides', () => {
      expect(about(findings, 'club_noowner')).toHaveLength(1);
      expect(about(findings, 'club_noowner', 'u_noowner')).toHaveLength(1);
    });

    it("a club whose plan differs from its buyer's: once", () => {
      expect(about(findings, 'club_lapsed')).toHaveLength(1);
    });

    it('a payment still waiting for a club: once', () => {
      expect(about(findings, 'cus_wait')).toHaveLength(1);
    });
  });

  describe('against Stripe', () => {
    let findings = [];
    beforeAll(async () => {
      const { snapshot, stripe } = brokenWorld();
      findings = (await reconcile?.(snapshot, { stripeSubscriptions: stripe }))?.findings ?? [];
    });

    it('a live subscription with no Pro record: once', () => {
      expect(about(findings, 'sub_orphan')).toHaveLength(1);
    });

    it("a Pro record that isn't the customer's live subscription: once", () => {
      expect(about(findings, 'sub_ghost')).toHaveLength(1);
    });

    it('a different status: once, with both sides', () => {
      expect(about(findings, 'sub_status')).toHaveLength(1);
      expect(about(findings, 'sub_status', 'past_due', 'active')).toHaveLength(1);
    });

    it('a different end date: once', () => {
      expect(about(findings, 'sub_ends')).toHaveLength(1);
    });

    it('a customer with two live subscriptions, naming both', () => {
      expect(about(findings, 'cus_twosubs', 'sub_twosubs_a', 'sub_twosubs_b').length).toBeGreaterThanOrEqual(1);
    });
  });

  it('reports IDs only, never a name or an email', async () => {
    const { snapshot, stripe } = brokenWorld();
    const result = await reconcile(snapshot, { stripeSubscriptions: stripe });
    const text = `${JSON.stringify(result.findings)}\n${formatReconcile(result)}`;
    for (const pattern of PERSONAL) expect(text).not.toMatch(pattern);
    expect(text).not.toMatch(/Waiting Club|treasurer\.|payer/);
  });

  it('without a Stripe key checks KV only, and says Stripe was not checked', async () => {
    const { snapshot } = brokenWorld();
    const result = await reconcile(snapshot, {});
    expect(result.stripeChecked).toBe(false);
    expect(formatReconcile(result)).toMatch(/stripe was not checked/i);
    expect(about(result.findings, 'club_noowner')).toHaveLength(1);
    expect(about(result.findings, 'sub_orphan')).toHaveLength(0);
    expect(about(result.findings, 'sub_status')).toHaveLength(0);
  });
});
