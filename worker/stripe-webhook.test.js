import { describe, it, expect, beforeEach, vi } from 'vitest';
import { handleStripeWebhook } from './stripe-webhook.js';
import { signStripePayload } from './stripe.js';
import { clubKey, entitlementKey, resolveAccess, resolveEntitlement } from './entitlements.js';
import { uidByCustomerKey, customerByUidKey } from './billing.js';
import { clubPendingKey, clubByCustomerKey } from './club-admin.js';

const WEBHOOK_SECRET = 'whsec_test';
const NOW = 1_800_000_000_000;

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed));
  const puts = [];
  return {
    store,
    puts,
    get: async (key, type) => {
      const raw = store.get(key);
      if (raw === undefined) return null;
      return type === 'json' ? JSON.parse(raw) : raw;
    },
    put: async (key, value, options) => { store.set(key, value); puts.push({ key, options }); },
    delete: async (key) => { store.delete(key); },
    list: async ({ prefix = '' } = {}) => ({
      keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
    }),
  };
}

const activeSub = (over = {}) => ({
  id: 'sub_1',
  status: 'active',
  customer: 'cus_1',
  cancel_at_period_end: false,
  metadata: { uid: 'u1' },
  items: { data: [{ price: { id: 'price_m', lookup_key: 'pro_monthly' }, current_period_end: 1_900_000_000 }] },
  ...over,
});

let kv;
let env;
let stripe;

beforeEach(() => {
  kv = makeKv();
  env = { PROFILES: kv, STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, ENTITLEMENT_ENFORCE: '1' };
  // `[]`: no subscription besides the one the event is about.
  stripe = { retrieveSubscription: vi.fn(async () => activeSub()), listSubscriptions: vi.fn(async () => []) };
});

function deliver(event, { sign = true, at = NOW, secret = WEBHOOK_SECRET, method = 'POST' } = {}) {
  const body = JSON.stringify(event);
  const headers = { 'content-type': 'application/json' };
  if (sign) headers['stripe-signature'] = signStripePayload(body, secret, Math.floor(at / 1000));
  const request = new Request('https://www.example.test/api/stripe/webhook', {
    method,
    headers,
    ...(method === 'GET' ? {} : { body }),
  });
  return handleStripeWebhook(request, env, { stripe, now: NOW });
}

const event = (type, object, id = 'evt_1') => ({ id, type, data: { object } });

describe('handleStripeWebhook security', () => {
  it('rejects unsigned, mis-signed and stale deliveries', async () => {
    const e = event('customer.subscription.updated', activeSub());
    expect((await deliver(e, { sign: false })).status).toBe(400);
    expect((await deliver(e, { secret: 'whsec_wrong' })).status).toBe(400);
    expect((await deliver(e, { at: NOW - 10 * 60 * 1000 })).status).toBe(400);
    expect(kv.store.has(entitlementKey('u1'))).toBe(false);
  });

  it('only accepts POST and needs its secret configured', async () => {
    expect((await deliver(event('x', {}), { method: 'GET' })).status).toBe(405);
    env.STRIPE_WEBHOOK_SECRET = undefined;
    expect((await deliver(event('x', {}))).status).toBe(503);
  });
});

describe('subscription lifecycle', () => {
  it('projects a checkout completion into a pro entitlement and links the customer', async () => {
    const res = await deliver(
      event('checkout.session.completed', { id: 'cs_1', client_reference_id: 'u1', customer: 'cus_1', subscription: 'sub_1' })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, applied: true, uid: 'u1' });
    expect(stripe.retrieveSubscription).toHaveBeenCalledWith('sub_1');
    expect(kv.store.get(customerByUidKey('u1'))).toBe('cus_1');
    expect(kv.store.get(uidByCustomerKey('cus_1'))).toBe('u1');
    expect(await resolveEntitlement(env, 'u1', NOW)).toMatchObject({ plan: 'pro', entitled: true, source: 'subscription' });
  });

  // The event body is never the final word: the subscription is re-fetched, so
  // an old "active" arriving after a newer "canceled" cannot resurrect access.
  it('re-fetches the subscription so out-of-order events converge', async () => {
    stripe.retrieveSubscription.mockResolvedValue(activeSub({ status: 'canceled', items: { data: [{ current_period_end: 1_700_000_000 }] } }));
    await deliver(event('customer.subscription.updated', activeSub({ status: 'active' }), 'evt_late_active'));

    const stored = JSON.parse(kv.store.get(entitlementKey('u1')));
    expect(stored.status).toBe('canceled');
    expect((await resolveEntitlement(env, 'u1', NOW)).entitled).toBe(false);
  });

  it('finds the uid through the customer link when metadata is missing', async () => {
    kv.store.set(uidByCustomerKey('cus_1'), 'u1');
    stripe.retrieveSubscription.mockResolvedValue(activeSub({ metadata: {} }));
    const res = await deliver(event('customer.subscription.created', activeSub({ metadata: {} })));
    expect(await res.json()).toMatchObject({ applied: true, uid: 'u1' });
  });

  it('acknowledges but cannot apply a subscription with no known user', async () => {
    stripe.retrieveSubscription.mockResolvedValue(activeSub({ metadata: {}, customer: 'cus_stranger' }));
    const res = await deliver(event('customer.subscription.created', activeSub({ metadata: {}, customer: 'cus_stranger' })));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ applied: false, reason: 'no_uid' });
  });

  it('marks deletion by projecting the canceled subscription', async () => {
    kv.store.set(entitlementKey('u1'), JSON.stringify({ status: 'active', currentPeriodEnd: NOW + 1 }));
    stripe.retrieveSubscription.mockResolvedValue(activeSub({ status: 'canceled', items: { data: [{ current_period_end: Math.floor(NOW / 1000) - 60 }] } }));
    await deliver(event('customer.subscription.deleted', activeSub({ status: 'canceled' })));
    expect((await resolveEntitlement(env, 'u1', NOW)).entitled).toBe(false);
  });

  it('treats a payment failure as a signal only', async () => {
    const res = await deliver(event('invoice.payment_failed', { customer: 'cus_1' }));
    expect(res.status).toBe(200);
    expect(stripe.retrieveSubscription).not.toHaveBeenCalled();
    expect(kv.store.has(entitlementKey('u1'))).toBe(false);
  });

  it('falls back to the event body when no secret key is available to re-fetch', async () => {
    env.STRIPE_SECRET_KEY = undefined;
    const res = await handleStripeWebhook(
      new Request('https://x/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': signStripePayload(JSON.stringify(event('customer.subscription.updated', activeSub())), WEBHOOK_SECRET, Math.floor(NOW / 1000)) },
        body: JSON.stringify(event('customer.subscription.updated', activeSub())),
      }),
      env,
      { now: NOW }
    );
    expect(await res.json()).toMatchObject({ applied: true, uid: 'u1' });
  });
});

// One customer can hold two: a renewal fails for longer than the grace period,
// they buy again, and Stripe cancels the old one days later. #336
describe('a customer with two subscriptions', () => {
  const NOW_SEC = NOW / 1000;
  const DAY_SEC = 24 * 60 * 60;
  const until = (seconds) => ({ data: [{ price: { lookup_key: 'pro_monthly' }, current_period_end: seconds }] });

  const oldSub = (over = {}) =>
    activeSub({ id: 'sub_old', created: NOW_SEC - 90 * DAY_SEC, items: until(NOW_SEC - 20 * DAY_SEC), ...over });
  const newSub = (over = {}) =>
    activeSub({ id: 'sub_new', created: NOW_SEC - DAY_SEC, items: until(NOW_SEC + 29 * DAY_SEC), ...over });
  const ended = (at) => ({ status: 'canceled', ended_at: at });

  let account;
  let delivered;

  beforeEach(() => {
    delivered = 0;
    stripe.retrieveSubscription.mockImplementation(async (id) => account.find((sub) => sub.id === id));
    // Newest first, as Stripe lists them.
    stripe.listSubscriptions.mockImplementation(async (customerId) =>
      account.filter((sub) => sub.customer === customerId).sort((a, b) => b.created - a.created)
    );
    kv.store.set(clubByCustomerKey('cus_1'), 'club-1');
    kv.store.set(clubKey('club-1'), JSON.stringify({ name: 'Downtown', status: 'active', currentPeriodEnd: NOW + 1 }));
  });

  /** The event Stripe sends about one subscription, given what the account holds by then. */
  const about = async (type, sub) => {
    delivered += 1;
    const res = await deliver(event(`customer.subscription.${type}`, sub, `evt_two_${delivered}`));
    expect(res.status).toBe(200);
  };
  const buyer = (at = NOW) => resolveEntitlement(env, 'u1', at);
  const member = (at = NOW) => resolveAccess(env, { uid: 'u2', clubId: 'club-1' }, at);

  it.each([
    ['canceled', oldSub(ended(NOW_SEC - 60))],
    ['canceled with paid time left', oldSub({ ...ended(NOW_SEC - 60), items: until(NOW_SEC + 300 * DAY_SEC) })],
    ['unpaid', oldSub({ status: 'unpaid' })],
    ['past due, in its grace period', oldSub({ status: 'past_due', items: until(NOW_SEC - DAY_SEC) })],
  ])('keeps the active one when an event arrives for another that is %s', async (_, old) => {
    account = [old, newSub()];
    await about('created', newSub());
    await about(old.status === 'canceled' ? 'deleted' : 'updated', old);

    const plan = { entitled: true, status: 'active', currentPeriodEnd: (NOW_SEC + 29 * DAY_SEC) * 1000 };
    expect(await buyer()).toMatchObject({ ...plan, source: 'subscription' });
    expect(await member()).toMatchObject({ ...plan, source: 'club' });
  });

  it.each([
    ['the old one ends first', ['old', 'new']],
    ['the new one arrives first', ['new', 'old']],
  ])('replaces an ended subscription with a new one when %s', async (_, order) => {
    const old = oldSub(ended(NOW_SEC - 10 * DAY_SEC));
    account = [old];
    await about('deleted', old);
    expect((await buyer()).entitled).toBe(false);

    account = [old, newSub()];
    for (const which of order) {
      // eslint-disable-next-line no-await-in-loop
      await about(which === 'new' ? 'created' : 'updated', which === 'new' ? newSub() : old);
    }
    expect(JSON.parse(kv.store.get(entitlementKey('u1')))).toMatchObject({ stripeSubscriptionId: 'sub_new', status: 'active' });
    expect((await member()).entitled).toBe(true);
  });

  // The old one's unpaid renewal can leave it a period end far in the future.
  // Nobody paid for that time, so it must not outlive the one that was paid.
  it('ends Pro with the paid period when the active one ends and the other already had', async () => {
    const periodEnd = NOW_SEC + 5 * DAY_SEC;
    const old = oldSub({ ...ended(NOW_SEC - 10 * DAY_SEC), items: until(NOW_SEC + 300 * DAY_SEC) });
    const last = newSub({ ...ended(NOW_SEC - 60), items: until(periodEnd) });
    account = [old, last];
    await about('deleted', last);
    await about('updated', old);

    for (const who of [buyer, member]) {
      // eslint-disable-next-line no-await-in-loop
      expect(await who()).toMatchObject({ entitled: true, status: 'canceled', currentPeriodEnd: periodEnd * 1000 });
      // eslint-disable-next-line no-await-in-loop
      expect((await who(periodEnd * 1000)).entitled).toBe(false);
    }
  });

  it('moves to the other active one when the stored one ends', async () => {
    account = [oldSub({ items: until(NOW_SEC + 9 * DAY_SEC) }), newSub()];
    await about('created', newSub());
    account = [account[0], newSub(ended(NOW_SEC - 60))];
    await about('deleted', account[1]);
    expect(await buyer()).toMatchObject({ entitled: true, status: 'active', currentPeriodEnd: (NOW_SEC + 9 * DAY_SEC) * 1000 });
  });

  it('prefers the one that renews to the one set to cancel', async () => {
    account = [oldSub({ items: until(NOW_SEC + 9 * DAY_SEC) }), newSub({ cancel_at_period_end: true })];
    await about('updated', account[1]);
    expect(await buyer()).toMatchObject({ status: 'active', cancelAtPeriodEnd: false });
  });

  it('does not let a purchase that never went through replace paid time', async () => {
    const last = oldSub({ ...ended(NOW_SEC - 60), items: until(NOW_SEC + 5 * DAY_SEC) });
    account = [last, newSub({ status: 'incomplete' })];
    await about('created', account[1]);
    expect(await buyer()).toMatchObject({ entitled: true, status: 'canceled' });
  });

  it('follows a single subscription through past due, renewal and cancellation', async () => {
    for (const [over, entitled] of [
      [{ status: 'past_due', items: until(NOW_SEC - DAY_SEC) }, true],
      [{ status: 'past_due', items: until(NOW_SEC - 8 * DAY_SEC) }, false],
      [{ status: 'active', items: until(NOW_SEC + 30 * DAY_SEC) }, true],
      [{ ...ended(NOW_SEC - 60), items: until(NOW_SEC - 60) }, false],
    ]) {
      account = [newSub(over)];
      // eslint-disable-next-line no-await-in-loop
      await about('updated', account[0]);
      const expected = { entitled, status: account[0].status };
      // eslint-disable-next-line no-await-in-loop
      expect(await buyer()).toMatchObject(expected);
      // eslint-disable-next-line no-await-in-loop
      expect(await member()).toMatchObject(expected);
    }
  });

  it('returns 500 and writes nothing when the other subscriptions cannot be read', async () => {
    account = [oldSub(ended(NOW_SEC - 60))];
    stripe.listSubscriptions.mockRejectedValue(new Error('stripe down'));
    const res = await deliver(event('customer.subscription.deleted', account[0], 'evt_list_down'));
    expect(res.status).toBe(500);
    expect(kv.store.has(entitlementKey('u1'))).toBe(false);
    expect(kv.store.has('stripe:event:evt_list_down')).toBe(false);
  });

  // Without the secret key there is only the event and the stored record.
  it('keeps the active one without a secret key to ask Stripe with', async () => {
    stripe = undefined;
    env.STRIPE_SECRET_KEY = undefined;
    await about('created', newSub());
    await about('deleted', oldSub(ended(NOW_SEC - 60)));
    expect(await buyer()).toMatchObject({ entitled: true, status: 'active' });

    await about('deleted', newSub({ ...ended(NOW_SEC), items: until(NOW_SEC) }));
    expect(await buyer()).toMatchObject({ entitled: false, status: 'canceled' });
  });
});

// Dates and shapes as Stripe sent them in the test-mode replay of #336: the
// renewal of 2026-12-19 fails, and Stripe gives up on 2027-01-10.
describe('a renewal that is not paid', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const RENEWAL = Date.parse('2026-12-19T23:16:00Z');
  const GAVE_UP = Date.parse('2027-01-10T00:33:00Z');
  const NEXT = { monthly: Date.parse('2027-01-19T23:16:00Z'), yearly: Date.parse('2027-12-19T23:16:00Z') };

  const renewed = (plan, over = {}) =>
    activeSub({
      items: { data: [{ price: { lookup_key: `pro_${plan}` }, current_period_start: RENEWAL / 1000, current_period_end: NEXT[plan] / 1000 }] },
      latest_invoice: { id: 'in_2', status: 'open' },
      ...over,
    });
  const pastDue = (plan) => renewed(plan, { status: 'past_due' });
  const canceled = (plan, at, reason, invoice) =>
    renewed(plan, {
      status: 'canceled', ended_at: at / 1000, latest_invoice: { id: 'in_2', status: invoice }, cancellation_details: { reason },
    });

  let delivered;

  beforeEach(() => {
    delivered = 0;
    kv.store.set(clubByCustomerKey('cus_1'), 'club-1');
    kv.store.set(clubKey('club-1'), JSON.stringify({ name: 'Downtown', status: 'active', currentPeriodEnd: RENEWAL }));
  });

  const now = async (sub) => {
    delivered += 1;
    stripe.retrieveSubscription.mockResolvedValue(sub);
    // An event's own copy has the invoice's id, never the invoice.
    const res = await deliver(event('customer.subscription.updated', { ...sub, latest_invoice: 'in_2' }, `evt_unpaid_${delivered}`));
    expect(res.status).toBe(200);
  };
  /** Whether the buyer and a member of their club have Pro. */
  const access = async (at) => {
    const buyer = await resolveEntitlement(env, 'u1', at);
    const member = await resolveAccess(env, { uid: 'u2', clubId: 'club-1' }, at);
    return [buyer.entitled, member.entitled];
  };

  it.each(['monthly', 'yearly'])('keeps Pro for 7 days after the last paid period (%s)', async (plan) => {
    await now(renewed(plan));
    await now(pastDue(plan));
    expect(await access(RENEWAL + 7 * DAY - 1)).toEqual([true, true]);
    expect(await access(RENEWAL + 7 * DAY)).toEqual([false, false]);
  });

  it.each([
    ['Stripe gives up', GAVE_UP, 'payment_failed', 'open'],
    ['Stripe gives up and writes the invoice off', GAVE_UP, 'payment_failed', 'uncollectible'],
    ['the buyer cancels while owing', RENEWAL + 2 * DAY, 'cancellation_requested', 'open'],
  ])('gives no Pro for the unpaid period once %s', async (_label, at, reason, invoice) => {
    await now(pastDue('yearly'));
    await now(canceled('yearly', at, reason, invoice));
    expect(await access(at)).toEqual([false, false]);
  });

  it('gives the whole new period once the payment goes through', async () => {
    await now(pastDue('monthly'));
    await now(renewed('monthly', { latest_invoice: { id: 'in_2', status: 'paid' } }));
    for (const who of [await resolveEntitlement(env, 'u1', RENEWAL + 8 * DAY), JSON.parse(kv.store.get(clubKey('club-1')))]) {
      expect(who).toMatchObject({ status: 'active', currentPeriodEnd: NEXT.monthly });
    }
    expect(await access(RENEWAL + 8 * DAY)).toEqual([true, true]);
  });

  // A canceled subscription stays canceled when its open invoice is paid, so
  // the invoice's own event is the only sure sign of it.
  it.each([
    ['named on the invoice', { subscription: 'sub_1' }],
    ['named under the invoice\'s parent', { parent: { subscription_details: { subscription: 'sub_1' } } }],
  ])('gives the period to someone who pays for it after Stripe gave up (%s)', async (_label, names) => {
    await now(pastDue('monthly'));
    await now(canceled('monthly', GAVE_UP, 'payment_failed', 'open'));
    stripe.retrieveSubscription.mockResolvedValue(canceled('monthly', GAVE_UP, 'payment_failed', 'paid'));
    const res = await deliver(event('invoice.paid', { id: 'in_2', customer: 'cus_1', billing_reason: 'subscription_cycle', ...names }, 'evt_paid_late'));
    expect(res.status).toBe(200);
    expect(await access(NEXT.monthly - 1)).toEqual([true, true]);
    expect(await access(NEXT.monthly)).toEqual([false, false]);
  });

  it('leaves the first invoice to the checkout, and an invoice for no subscription alone', async () => {
    await deliver(event('invoice.paid', { customer: 'cus_1', billing_reason: 'subscription_create', subscription: 'sub_1' }, 'evt_first'));
    await deliver(event('invoice.paid', { customer: 'cus_1', billing_reason: 'manual' }, 'evt_manual'));
    expect(stripe.retrieveSubscription).not.toHaveBeenCalled();
    expect(kv.store.has(entitlementKey('u1'))).toBe(false);
  });

  it('keeps Pro to the end of a paid period someone cancels in', async () => {
    await now(canceled('monthly', RENEWAL + 2 * DAY, 'cancellation_requested', 'paid'));
    expect(await access(NEXT.monthly - 1)).toEqual([true, true]);
    expect(await access(NEXT.monthly)).toEqual([false, false]);
  });

  it('counts from the paid period without a secret key to ask Stripe with', async () => {
    stripe = undefined;
    env.STRIPE_SECRET_KEY = undefined;
    const send = (sub, id) => deliver(event('customer.subscription.updated', { ...sub, latest_invoice: 'in_2' }, id));
    await send(pastDue('monthly'), 'evt_keyless_1');
    expect((await resolveEntitlement(env, 'u1', RENEWAL + 7 * DAY)).entitled).toBe(false);
    await send(canceled('monthly', GAVE_UP, 'payment_failed', 'open'), 'evt_keyless_2');
    expect((await resolveEntitlement(env, 'u1', GAVE_UP)).entitled).toBe(false);
  });
});

describe('the club a payment leaves behind', () => {
  const checkout = (over = {}) => ({
    id: 'cs_1',
    client_reference_id: 'u1',
    customer: 'cus_1',
    subscription: 'sub_1',
    metadata: { uid: 'u1', club_name: 'Downtown Speakers' },
    customer_details: { email: 'treasurer@downtown.example' },
    ...over,
  });

  const createdClub = () => {
    const clubId = kv.store.get(clubByCustomerKey('cus_1'));
    return clubId ? JSON.parse(kv.store.get(`club:${clubId}`)) : null;
  };

  // Payment is the one moment the club's name and an address both exist, and
  // the one moment the buyer is paying attention. The club is theirs before
  // they go looking for it, with no operator in the loop.
  it('creates the club, carrying the name and the billing address into it', async () => {
    await deliver(event('checkout.session.completed', checkout()));

    expect(createdClub()).toMatchObject({
      name: 'Downtown Speakers',
      billingEmail: 'treasurer@downtown.example',
      stripeCustomerId: 'cus_1',
      plan: 'pro',
      status: 'active',
    });
    // The operator path is the exception now, so nothing is queued.
    expect(kv.store.has(clubPendingKey('cus_1'))).toBe(false);
  });

  it('makes the buyer the admin of the club they paid for', async () => {
    await deliver(event('checkout.session.completed', checkout()));
    const clubId = kv.store.get(clubByCustomerKey('cus_1'));
    expect(JSON.parse(kv.store.get(`club-member:${clubId}:zoom:u1`))).toMatchObject({ role: 'admin' });
  });

  // An empty field never blocks checkout; the club is named after its code.
  it('creates a club with a placeholder name when the buyer skipped the field', async () => {
    await deliver(event('checkout.session.completed', checkout({ metadata: { uid: 'u1' } })));
    expect(createdClub().name).toMatch(/^Club [0-9A-Z]{4}$/);
  });

  // Not 'active' by assumption: the club must lapse on the date the buyer was
  // actually told, which only the subscription knows.
  it('copies the plan off the subscription rather than assuming it is active', async () => {
    stripe.retrieveSubscription = vi.fn(async () =>
      activeSub({ status: 'past_due', cancel_at_period_end: true })
    );
    await deliver(event('checkout.session.completed', checkout()));

    expect(createdClub()).toMatchObject({
      status: 'past_due',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: 1_900_000_000_000,
    });
  });

  // The sale must never fail because the club could not be minted.
  it('falls back to the pending record when creation cannot happen', async () => {
    // No customer id: nothing to key a club on, and nothing to look one up by.
    await deliver(event('checkout.session.completed', checkout({ customer: null })));
    expect(createdClub()).toBeNull();
  });

  it('does not queue a second club for a customer who already has one', async () => {
    kv.store.set(clubByCustomerKey('cus_1'), 'club-1');
    await deliver(event('checkout.session.completed', checkout()));
    expect(kv.store.has(clubPendingKey('cus_1'))).toBe(false);
  });

  // The pending record rides the same idempotency marker as everything else:
  // a redelivered event short-circuits before any of this runs.
  it('writes once, because a duplicate event never reaches it', async () => {
    await deliver(event('checkout.session.completed', checkout(), 'evt_dup'));
    kv.store.delete(clubPendingKey('cus_1'));

    const again = await deliver(event('checkout.session.completed', checkout(), 'evt_dup'));

    expect(await again.json()).toEqual({ received: true, duplicate: true });
    expect(kv.store.has(clubPendingKey('cus_1'))).toBe(false);
  });
});

describe('idempotency and retries', () => {
  it('processes an event once and treats redelivery as a no-op', async () => {
    await deliver(event('customer.subscription.updated', activeSub(), 'evt_same'));
    const again = await deliver(event('customer.subscription.updated', activeSub(), 'evt_same'));
    expect(await again.json()).toEqual({ received: true, duplicate: true });
    expect(stripe.retrieveSubscription).toHaveBeenCalledTimes(1);

    const marker = kv.puts.find((p) => p.key === 'stripe:event:evt_same');
    expect(marker.options).toEqual({ expirationTtl: 30 * 24 * 60 * 60 });
  });

  it('returns 500 without remembering the event when processing fails, so Stripe retries', async () => {
    stripe.retrieveSubscription.mockRejectedValue(new Error('stripe down'));
    const res = await deliver(event('customer.subscription.updated', activeSub(), 'evt_fail'));
    expect(res.status).toBe(500);
    expect(kv.store.has('stripe:event:evt_fail')).toBe(false);
  });

  it('rejects malformed JSON and events without an id', async () => {
    const raw = 'not json';
    const res = await handleStripeWebhook(
      new Request('https://x/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': signStripePayload(raw, WEBHOOK_SECRET, Math.floor(NOW / 1000)) },
        body: raw,
      }),
      env,
      { stripe, now: NOW }
    );
    expect(res.status).toBe(400);
    expect((await deliver({ type: 'x', data: {} })).status).toBe(400);
  });
});

describe('analytics', () => {
  let posthog;
  const captured = () => posthog.mock.calls.map(([, init]) => JSON.parse(init.body));
  const named = (name) => captured().filter((b) => b.event === name);

  beforeEach(() => {
    posthog = vi.fn(async () => new Response('{}'));
    env.POSTHOG_API_KEY = 'phc_test';
    env.WEB_ORIGIN = 'https://www.timer.simple-tech.app';
  });

  function deliverWithAnalytics(e, deps = {}) {
    const body = JSON.stringify(e);
    return handleStripeWebhook(
      new Request('https://www.example.test/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': signStripePayload(body, WEBHOOK_SECRET, Math.floor(NOW / 1000)) },
        body,
      }),
      env,
      { stripe, now: NOW, fetchImpl: posthog, ...deps }
    );
  }

  const checkout = {
    id: 'cs_1',
    client_reference_id: 'u1',
    customer: 'cus_1',
    subscription: 'sub_1',
    amount_total: 599,
    currency: 'cad',
    metadata: { uid: 'u1', club_name: 'Downtown Speakers' },
    customer_details: { email: 'treasurer@downtown.example', name: 'Pat Treasurer' },
  };

  it('records the sale as zoom:<uid>, and never the buyer’s email or name', async () => {
    const res = await deliverWithAnalytics({ ...event('checkout.session.completed', checkout), created: 1_799_999_990, livemode: false });
    expect(res.status).toBe(200);

    const [started] = named('subscription_started');
    expect(started.properties).toMatchObject({
      distinct_id: 'zoom:u1',
      interval: 'monthly',
      amount: 5.99,
      currency: 'CAD',
      plan_scope: 'club',
      livemode: false,
    });
    expect(JSON.stringify(captured())).not.toMatch(/treasurer|Pat|downtown\.example/i);
  });

  it('sets the buyer’s plan person property once the subscription is applied', async () => {
    await deliverWithAnalytics(event('checkout.session.completed', checkout));
    const plan = named('$set').find((b) => b.properties.distinct_id === 'zoom:u1');
    expect(plan.properties.$set).toEqual({ plan: 'pro', pro_source: 'personal', pro_status: 'active' });
  });

  it('moves the plan of everyone in the club the subscription pays for', async () => {
    kv.store.set(clubByCustomerKey('cus_1'), 'club-1');
    kv.store.set('club:club-1', JSON.stringify({ name: 'Downtown', status: 'active', currentPeriodEnd: NOW + 1 }));
    kv.store.set('club-member:club-1:zoom:u1', JSON.stringify({ role: 'admin' }));
    kv.store.set('club-member:club-1:zoom:u2', JSON.stringify({ role: 'member' }));
    stripe.retrieveSubscription.mockResolvedValue(
      activeSub({ status: 'canceled', items: { data: [{ current_period_end: Math.floor(NOW / 1000) - 60 }] } })
    );

    await deliverWithAnalytics(event('customer.subscription.deleted', activeSub({ status: 'canceled' })));

    const plans = Object.fromEntries(named('$set').map((b) => [b.properties.distinct_id, b.properties.$set.plan]));
    expect(plans).toEqual({ 'zoom:u1': 'free', 'zoom:u2': 'free' });
    expect(named('subscription_ended')).toHaveLength(1);
  });

  it('records a cancellation the buyer scheduled from the portal', async () => {
    const sub = activeSub({ cancel_at_period_end: true });
    await deliverWithAnalytics({ id: 'evt_c', type: 'customer.subscription.updated', data: { object: sub, previous_attributes: { cancel_at_period_end: false } } });
    expect(named('subscription_canceled')[0].properties).toMatchObject({ distinct_id: 'zoom:u1', ends: 'period_end' });
  });

  // These name no subscription, so they change no state, and still reach PostHog.
  it('records renewals and refunds without touching entitlement state', async () => {
    kv.store.set(uidByCustomerKey('cus_1'), 'u1');
    await deliverWithAnalytics(
      event('invoice.paid', { customer: 'cus_1', billing_reason: 'subscription_cycle', amount_paid: 599, currency: 'cad' }, 'evt_r')
    );
    await deliverWithAnalytics(event('charge.refunded', { customer: 'cus_1', amount_refunded: 599, currency: 'cad', refunded: true }, 'evt_f'));
    expect(named('subscription_renewed')).toHaveLength(1);
    expect(named('subscription_refunded')).toHaveLength(1);
    expect(stripe.retrieveSubscription).not.toHaveBeenCalled();
    expect(kv.store.has(entitlementKey('u1'))).toBe(false);
  });

  it('records a failed payment', async () => {
    kv.store.set(uidByCustomerKey('cus_1'), 'u1');
    await deliverWithAnalytics(event('invoice.payment_failed', { customer: 'cus_1', billing_reason: 'subscription_cycle', amount_due: 599, currency: 'cad' }));
    expect(named('subscription_payment_failed')[0].properties).toMatchObject({ distinct_id: 'zoom:u1', billing_reason: 'subscription_cycle' });
  });

  // The rule this module lives by: Stripe's answer is about the state, never
  // about whether PostHog was reachable.
  it('still answers 200, and remembers the event, when PostHog is down', async () => {
    posthog.mockRejectedValue(new Error('posthog down'));
    const res = await deliverWithAnalytics(event('checkout.session.completed', checkout, 'evt_ph_down'));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, applied: true, uid: 'u1' });
    expect(kv.store.has('stripe:event:evt_ph_down')).toBe(true);
  });

  it('still answers 200 when PostHog hangs, by leaving the work to waitUntil', async () => {
    posthog.mockImplementation(() => new Promise(() => {}));
    const waited = [];
    const res = await deliverWithAnalytics(event('checkout.session.completed', checkout, 'evt_hang'), {
      ctx: { waitUntil: (p) => waited.push(p) },
    });
    expect(res.status).toBe(200);
    expect(waited).toHaveLength(1);
  });

  it('sends nothing for a redelivered event', async () => {
    await deliverWithAnalytics(event('checkout.session.completed', checkout, 'evt_twice'));
    const before = posthog.mock.calls.length;
    await deliverWithAnalytics(event('checkout.session.completed', checkout, 'evt_twice'));
    expect(posthog.mock.calls.length).toBe(before);
  });

  it('sends nothing when processing failed, so the retry is the one that counts', async () => {
    stripe.retrieveSubscription.mockRejectedValue(new Error('stripe down'));
    const res = await deliverWithAnalytics(event('customer.subscription.deleted', activeSub(), 'evt_fail_ph'));
    expect(res.status).toBe(500);
    expect(posthog).not.toHaveBeenCalled();
  });
});
