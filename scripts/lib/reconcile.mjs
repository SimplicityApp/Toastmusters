/**
 * Where the KV records disagree with each other, and with Stripe (#244), for
 * `npm run data -- reconcile`.
 *
 * Each disagreement is one finding, with both sides, by ID only: no name, email
 * or club name, so the report can be pasted into an issue. Nothing is changed;
 * each finding says what to look at, and `find <id>` shows the records.
 *
 * Inside KV: customer ↔ user links; club ↔ code, customer and billing email
 * indexes; live member row ↔ `club-of:` pointer; an account live in two clubs;
 * an owner without a member row; a club whose plan differs from its buyer's;
 * a payment still waiting for a club.
 *
 * Against Stripe, when its subscriptions are given: a live subscription with no
 * Pro record; a Pro record Stripe doesn't know, or that isn't the customer's
 * live subscription; a different status or end date; a customer with two live
 * subscriptions.
 */

import { isLiveMember, normalizeEmail } from '../../worker/club-admin.js';
import { parseValue } from './core-db.mjs';

// What Stripe still bills, or retries: the statuses that mean "paying".
const LIVE = new Set(['active', 'trialing', 'past_due']);

const when = (ms) => (typeof ms === 'number' ? new Date(ms).toISOString().slice(0, 10) : null);

/** A Stripe subscription's period end in ms: on its item in newer API versions, on itself in older ones. */
function periodEnd(subscription) {
  const seconds = subscription.items?.data?.[0]?.current_period_end ?? subscription.current_period_end;
  return typeof seconds === 'number' ? seconds * 1000 : null;
}

/**
 * @param {{entries: Array<{key: string, value: string}>}} snapshot - from readSnapshot
 * @param {{stripeSubscriptions?: Object[]}} [options] - every subscription, any status; none: KV only
 * @returns {Promise<{findings: Object[], stripeChecked: boolean}>}
 */
export async function reconcile(snapshot, { stripeSubscriptions } = {}) {
  const kv = new Map(snapshot.entries.map((entry) => [entry.key, parseValue(entry.value)]));
  const under = (prefix) => [...kv].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key.slice(prefix.length), value]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const findings = [];
  const report = (check, details) => findings.push({ check, ...details });

  // Customer ↔ user.
  for (const [customer, uid] of under('stripe:customer:')) {
    const back = kv.get(`stripe:customer-by-uid:zoom:${uid}`) ?? null;
    if (back !== customer) report('customer-link', { customer, uid, customerNamesUser: uid, userNamesCustomer: back });
  }
  for (const [uid, customer] of under('stripe:customer-by-uid:zoom:')) {
    if (!kv.has(`stripe:customer:${customer}`)) report('customer-link', { customer, uid, customerNamesUser: null, userNamesCustomer: customer });
  }

  // Clubs and their indexes.
  const clubs = new Map(under('club:').filter(([, club]) => club && typeof club === 'object'));
  for (const [clubId, club] of clubs) {
    // The Worker writes the code normalised in both places (createClubFromPending).
    const code = club.code ?? null;
    const byCode = kv.get(`club-by-code:${code}`) ?? null;
    if (byCode !== clubId) report('club-code-index', { club: clubId, code, indexNames: byCode });
    if (club.stripeCustomerId) {
      const byCustomer = kv.get(`club-by-customer:${club.stripeCustomerId}`) ?? null;
      if (byCustomer !== clubId) report('club-customer-index', { club: clubId, customer: club.stripeCustomerId, indexNames: byCustomer });
    }
    if (club.billingEmail) {
      const byEmail = kv.get(`club-by-email:${normalizeEmail(club.billingEmail)}`) ?? null;
      if (byEmail !== clubId) report('club-email-index', { club: clubId, indexNames: byEmail });
    }
  }
  for (const [code, clubId] of under('club-by-code:')) {
    const clubCode = clubs.get(clubId)?.code ?? null;
    if (clubCode !== code) report('club-code-index', { club: clubId, code, indexNames: clubId, clubHasCode: clubCode });
  }
  for (const [customer, clubId] of under('club-by-customer:')) {
    if ((clubs.get(clubId)?.stripeCustomerId ?? null) !== customer) report('club-customer-index', { club: clubId, customer, indexNames: clubId, clubHasCustomer: clubs.get(clubId)?.stripeCustomerId ?? null });
  }
  for (const [email, clubId] of under('club-by-email:')) {
    // By club only: the key is an address.
    if (normalizeEmail(clubs.get(clubId)?.billingEmail) !== email) report('club-email-index', { club: clubId, indexNames: clubId, clubHasThatEmail: false });
  }

  // Members and pointers.
  const liveClubsOf = new Map();
  for (const [rest, row] of under('club-member:')) {
    const match = rest.match(/^(.+):zoom:(.+)$/);
    if (!match || !isLiveMember(row)) continue;
    const [, clubId, uid] = match;
    liveClubsOf.set(uid, [...(liveClubsOf.get(uid) ?? []), clubId]);
    const pointer = kv.get(`club-of:zoom:${uid}`)?.clubId ?? null;
    if (pointer !== clubId) report('member-without-pointer', { uid, club: clubId, pointerNames: pointer });
  }
  for (const [uid, pointer] of under('club-of:zoom:')) {
    const clubId = pointer?.clubId ?? null;
    if (!isLiveMember(kv.get(`club-member:${clubId}:zoom:${uid}`))) report('pointer-without-member', { uid, club: clubId });
  }
  for (const [uid, clubIds] of liveClubsOf) {
    if (clubIds.length > 1) report('live-in-two-clubs', { uid, clubs: clubIds });
  }

  for (const [clubId, club] of clubs) {
    // The owner.
    if (club.ownerUid && !isLiveMember(kv.get(`club-member:${clubId}:zoom:${club.ownerUid}`))) {
      report('owner-not-member', { club: clubId, uid: club.ownerUid });
    }
    // The club's plan is copied from its buyer's Pro record on every Stripe event.
    if (!club.stripeCustomerId) continue;
    const buyer = club.ownerUid ?? kv.get(`stripe:customer:${club.stripeCustomerId}`) ?? null;
    const pro = buyer ? kv.get(`entitlement:zoom:${buyer}`) : null;
    if (!pro || pro.stripeCustomerId !== club.stripeCustomerId) continue;
    if (club.status !== pro.status || (club.currentPeriodEnd ?? null) !== (pro.currentPeriodEnd ?? null) || Boolean(club.cancelAtPeriodEnd) !== Boolean(pro.cancelAtPeriodEnd)) {
      report('club-plan', {
        club: clubId,
        uid: buyer,
        subscription: pro.stripeSubscriptionId ?? null,
        clubSays: { status: club.status ?? null, ends: when(club.currentPeriodEnd), cancelAtPeriodEnd: Boolean(club.cancelAtPeriodEnd) },
        buyerSays: { status: pro.status ?? null, ends: when(pro.currentPeriodEnd), cancelAtPeriodEnd: Boolean(pro.cancelAtPeriodEnd) },
      });
    }
  }

  for (const [customer, pending] of under('club-pending:')) {
    if (!kv.has(`club-by-customer:${customer}`)) {
      report('payment-waiting-for-club', { customer, uid: pending?.uid ?? null, paid: when(pending?.paidAt) });
    }
  }

  const stripeChecked = Array.isArray(stripeSubscriptions);
  if (stripeChecked) checkStripe(kv, under, stripeSubscriptions, report);
  return { findings, stripeChecked };
}

function checkStripe(kv, under, subscriptions, report) {
  const byId = new Map(subscriptions.map((subscription) => [subscription.id, subscription]));
  const customerOf = (subscription) => (typeof subscription.customer === 'string' ? subscription.customer : subscription.customer?.id ?? null);
  const liveByCustomer = new Map();
  for (const subscription of subscriptions) {
    if (!LIVE.has(subscription.status)) continue;
    const customer = customerOf(subscription);
    liveByCustomer.set(customer, [...(liveByCustomer.get(customer) ?? []), subscription.id]);
  }

  for (const [uid, pro] of under('entitlement:zoom:')) {
    const id = pro?.stripeSubscriptionId;
    if (!id) continue;
    const subscription = byId.get(id);
    if (!subscription) {
      report('pro-unknown-to-stripe', { uid, subscription: id, customer: pro.stripeCustomerId ?? null });
      continue;
    }
    const stripe = { status: subscription.status, ends: when(periodEnd(subscription)), cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end) };
    const ours = { status: pro.status ?? null, ends: when(pro.currentPeriodEnd), cancelAtPeriodEnd: Boolean(pro.cancelAtPeriodEnd) };
    if (stripe.status !== ours.status || periodEnd(subscription) !== (pro.currentPeriodEnd ?? null) || stripe.cancelAtPeriodEnd !== ours.cancelAtPeriodEnd) {
      report('pro-differs-from-stripe', { uid, subscription: id, kvSays: ours, stripeSays: stripe });
      continue;
    }
    const live = liveByCustomer.get(customerOf(subscription)) ?? [];
    if (!LIVE.has(subscription.status) && live.length) {
      report('pro-not-live-subscription', { uid, subscription: id, customer: customerOf(subscription), liveSubscriptions: live });
    }
  }

  for (const subscription of subscriptions) {
    if (!LIVE.has(subscription.status)) continue;
    const customer = customerOf(subscription);
    const uid = subscription.metadata?.uid || kv.get(`stripe:customer:${customer}`) || null;
    if (!uid || !kv.has(`entitlement:zoom:${uid}`)) {
      report('live-subscription-without-pro', { subscription: subscription.id, customer, uid, status: subscription.status });
    }
  }

  for (const [customer, live] of liveByCustomer) {
    if (live.length > 1) report('two-live-subscriptions', { customer, uid: kv.get(`stripe:customer:${customer}`) ?? null, subscriptions: [...live].sort() });
  }
}

/**
 * Every subscription in Stripe, any status, 100 a page. Needs only read access
 * to subscriptions (a restricted key, Q3).
 */
export async function fetchStripeSubscriptions(apiKey, fetchImpl = fetch) {
  const all = [];
  let after = null;
  for (;;) {
    const query = new URLSearchParams({ status: 'all', limit: '100', ...(after ? { starting_after: after } : {}) });
    const response = await fetchImpl(`https://api.stripe.com/v1/subscriptions?${query}`, { headers: { Authorization: `Bearer ${apiKey}` } });
    const page = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Stripe answered ${response.status}: ${page?.error?.message ?? 'no message'}`);
    all.push(...(page.data ?? []));
    if (!page.has_more || !page.data?.length) return all;
    after = page.data[page.data.length - 1].id;
  }
}

const EXPLAIN = {
  'customer-link': 'the Stripe customer and the account do not name each other',
  'club-code-index': "the club's code and the code index disagree",
  'club-customer-index': "the club's Stripe customer and the customer index disagree",
  'club-email-index': "the club's billing email and the email index disagree",
  'member-without-pointer': 'a live member row with no club-of pointer to it',
  'pointer-without-member': 'a club-of pointer with no live member row',
  'live-in-two-clubs': 'an account live in more than one club',
  'owner-not-member': 'the owner has no live member row',
  'club-plan': "the club's plan differs from its buyer's Pro record",
  'payment-waiting-for-club': 'a payment still waiting for its club',
  'pro-unknown-to-stripe': 'a Pro record for a subscription Stripe does not have',
  'pro-differs-from-stripe': 'a Pro record that differs from its Stripe subscription',
  'pro-not-live-subscription': "a Pro record that isn't the customer's live subscription",
  'live-subscription-without-pro': 'a live Stripe subscription with no Pro record',
  'two-live-subscriptions': 'a Stripe customer with two live subscriptions',
};

/** The report as text, one line per finding. */
export function formatReconcile({ findings, stripeChecked }) {
  const lines = findings.map(({ check, ...details }) => `${EXPLAIN[check] ?? check}: ${JSON.stringify(details)}`);
  lines.push(findings.length ? `${findings.length} disagreement${findings.length === 1 ? '' : 's'}.` : 'Everything agrees.');
  if (!stripeChecked) lines.push('Stripe was not checked: no Stripe key. KV only.');
  return lines.join('\n');
}
