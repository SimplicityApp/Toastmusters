import { describe, it, expect, vi } from 'vitest';
import {
  BILLING_EVENTS,
  billingEventsFor,
  intervalOfInvoice,
  intervalOfPrice,
  majorUnits,
  promotionCodeOf,
  sendBillingAnalytics,
} from './billing-analytics.js';
import { uidByCustomerKey } from './billing.js';
import { clubByCustomerKey } from './club-admin.js';

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    store,
    get: async (key, type) => {
      const raw = store.get(key);
      if (raw === undefined) return null;
      return type === 'json' ? JSON.parse(raw) : raw;
    },
    put: async (key, value) => { store.set(key, value); },
    delete: async (key) => { store.delete(key); },
  };
}

const envWith = (seed = {}) => ({
  PROFILES: makeKv({ [uidByCustomerKey('cus_1')]: 'u1', ...seed }),
  POSTHOG_API_KEY: 'phc_test',
  WEB_ORIGIN: 'https://www.timer.simple-tech.app',
});

const event = (type, object, extra = {}) => ({ id: 'evt_1', type, created: 1_800_000_000, livemode: true, data: { object }, ...extra });

const monthlyPrice = { id: 'price_m', lookup_key: 'pro_monthly', recurring: { interval: 'month' } };
const subscription = (over = {}) => ({
  id: 'sub_1',
  status: 'active',
  customer: 'cus_1',
  metadata: { uid: 'u1' },
  items: { data: [{ price: monthlyPrice, current_period_end: 1_802_592_000 }] },
  ...over,
});

describe('reading Stripe objects', () => {
  it('names the interval from the lookup key, then the recurring interval', () => {
    expect(intervalOfPrice({ lookup_key: 'pro_yearly' })).toBe('yearly');
    expect(intervalOfPrice({ recurring: { interval: 'month' } })).toBe('monthly');
    expect(intervalOfPrice({ recurring: { interval: 'week' } })).toBeNull();
    expect(intervalOfPrice(null)).toBeNull();
  });

  // After API 2025-03 an invoice line carries a price id, not a price.
  it('falls back to the line period for an invoice without a price object', () => {
    const line = (start, end) => ({ lines: { data: [{ pricing: { price_details: { price: 'price_y' } }, period: { start, end } }] } });
    expect(intervalOfInvoice(line(0, 365 * 86400))).toBe('yearly');
    expect(intervalOfInvoice(line(0, 31 * 86400))).toBe('monthly');
    expect(intervalOfInvoice({ lines: { data: [{ price: monthlyPrice }] } })).toBe('monthly');
    expect(intervalOfInvoice({})).toBeNull();
  });

  it('turns minor units into money, except in zero-decimal currencies', () => {
    expect(majorUnits(5999, 'cad')).toBe(59.99);
    expect(majorUnits(0, 'cad')).toBe(0);
    expect(majorUnits(500, 'JPY')).toBe(500);
    expect(majorUnits(undefined, 'cad')).toBeNull();
  });

  it('finds the promotion code id on any of the shapes Stripe uses', () => {
    expect(promotionCodeOf({ discounts: [{ promotion_code: 'promo_a' }] })).toBe('promo_a');
    expect(promotionCodeOf({ discount: { promotion_code: { id: 'promo_b' } } })).toBe('promo_b');
    expect(promotionCodeOf({ total_details: { breakdown: { discounts: [{ discount: { promotion_code: 'promo_c' } }] } } })).toBe('promo_c');
    // Unexpanded discount ids say nothing about the code.
    expect(promotionCodeOf({ discounts: ['di_1'] }, { discount: null })).toBeNull();
    expect(promotionCodeOf({ discounts: [] }, { discount: { promotion_code: 'promo_d' } })).toBe('promo_d');
  });
});

describe('billingEventsFor', () => {
  it('starts a subscription from a completed checkout, with what the buyer paid', async () => {
    const env = envWith();
    const session = {
      id: 'cs_1',
      client_reference_id: 'u1',
      customer: 'cus_1',
      subscription: 'sub_1',
      amount_total: 4799,
      currency: 'cad',
      payment_status: 'paid',
      discounts: [{ coupon: 'co_1', promotion_code: 'promo_launch' }],
      customer_details: { email: 'treasurer@club.example', name: 'Pat Treasurer' },
    };
    const events = await billingEventsFor(env, event('checkout.session.completed', session), {
      uid: 'u1',
      subscription: subscription({ items: { data: [{ price: { lookup_key: 'pro_yearly' } }] } }),
      minted: true,
    });

    expect(events).toEqual([
      {
        name: BILLING_EVENTS.STARTED,
        uid: 'u1',
        properties: {
          interval: 'yearly',
          amount: 47.99,
          currency: 'CAD',
          promotion_code: 'promo_launch',
          plan_scope: 'club',
          status: 'active',
          payment_status: 'paid',
        },
      },
    ]);
  });

  it('says personal for a customer whose money pays for no club', async () => {
    const [started] = await billingEventsFor(
      envWith(),
      event('checkout.session.completed', { client_reference_id: 'u1', customer: 'cus_1', subscription: 'sub_1', amount_total: 599, currency: 'cad' }),
      { subscription: subscription() }
    );
    expect(started.properties).toMatchObject({ plan_scope: 'personal', interval: 'monthly', promotion_code: null });
  });

  it('ignores a checkout that bought no subscription', async () => {
    expect(await billingEventsFor(envWith(), event('checkout.session.completed', { client_reference_id: 'u1' }))).toEqual([]);
  });

  it('renews on a paid cycle invoice only, finding the uid through the customer', async () => {
    const env = envWith({ [clubByCustomerKey('cus_1')]: 'club-1' });
    const invoice = (reason) => ({
      customer: 'cus_1',
      billing_reason: reason,
      amount_paid: 5999,
      currency: 'cad',
      lines: { data: [{ period: { start: 1_800_000_000, end: 1_800_000_000 + 365 * 86400 } }] },
    });

    expect(await billingEventsFor(env, event('invoice.paid', invoice('subscription_cycle')))).toEqual([
      {
        name: BILLING_EVENTS.RENEWED,
        uid: 'u1',
        properties: { interval: 'yearly', amount: 59.99, currency: 'CAD', promotion_code: null, plan_scope: 'club' },
      },
    ]);
    // The first invoice is subscription_started's, from the checkout.
    expect(await billingEventsFor(env, event('invoice.paid', invoice('subscription_create')))).toEqual([]);
  });

  it('records a failed payment, first or renewal, with whether Stripe will retry', async () => {
    const [failed] = await billingEventsFor(
      envWith(),
      event('invoice.payment_failed', {
        customer: 'cus_unknown',
        parent: { subscription_details: { metadata: { uid: 'u9' } } },
        billing_reason: 'subscription_cycle',
        amount_due: 599,
        currency: 'cad',
        attempt_count: 2,
        next_payment_attempt: 1_800_100_000,
      })
    );
    expect(failed).toEqual({
      name: BILLING_EVENTS.PAYMENT_FAILED,
      uid: 'u9',
      properties: {
        interval: null,
        amount: 5.99,
        currency: 'CAD',
        billing_reason: 'subscription_cycle',
        attempt_count: 2,
        will_retry: true,
        plan_scope: 'personal',
      },
    });
  });

  it('cancels at the period end when an update turns cancel_at_period_end on', async () => {
    const sub = subscription({
      cancel_at_period_end: true,
      cancellation_details: { reason: 'cancellation_requested', feedback: 'too_expensive', comment: 'Our treasurer Pat said no' },
    });
    const events = await billingEventsFor(
      envWith(),
      event('customer.subscription.updated', sub, { data: { object: sub, previous_attributes: { cancel_at_period_end: false } } }),
      { uid: 'u1' }
    );
    expect(events).toEqual([
      {
        name: BILLING_EVENTS.CANCELED,
        uid: 'u1',
        properties: {
          interval: 'monthly',
          plan_scope: 'personal',
          ends: 'period_end',
          ends_at: new Date(1_802_592_000 * 1000).toISOString(),
          feedback: 'too_expensive',
        },
      },
    ]);
    expect(JSON.stringify(events)).not.toContain('Pat');
  });

  // Newer portals schedule with cancel_at instead.
  it('also reads a cancellation scheduled through cancel_at', async () => {
    const sub = subscription({ cancel_at: 1_802_000_000 });
    const [canceled] = await billingEventsFor(
      envWith(),
      event('customer.subscription.updated', sub, { data: { object: sub, previous_attributes: { cancel_at: null } } })
    );
    expect(canceled.properties).toMatchObject({ ends: 'period_end', ends_at: new Date(1_802_000_000 * 1000).toISOString() });
  });

  it('reactivates when a scheduled cancellation is withdrawn, and ignores other updates', async () => {
    const sub = subscription({ cancel_at_period_end: false });
    const withdrawn = await billingEventsFor(
      envWith(),
      event('customer.subscription.updated', sub, { data: { object: sub, previous_attributes: { cancel_at_period_end: true } } })
    );
    expect(withdrawn.map((e) => e.name)).toEqual([BILLING_EVENTS.REACTIVATED]);

    const renewalTick = await billingEventsFor(
      envWith(),
      event('customer.subscription.updated', sub, { data: { object: sub, previous_attributes: { current_period_end: 1 } } })
    );
    expect(renewalTick).toEqual([]);
  });

  // Seen on dev 2026-12-17: the customer portal schedules the cancellation,
  // then records the chosen reason in a second update ~80 ms later.
  it('records the reason the portal sends in a later update, without the comment', async () => {
    const sub = subscription({
      cancel_at_period_end: true,
      cancellation_details: { reason: 'cancellation_requested', feedback: 'unused', comment: 'Pat moved clubs' },
    });
    const events = await billingEventsFor(
      envWith(),
      event('customer.subscription.updated', sub, {
        data: { object: sub, previous_attributes: { cancellation_details: { comment: null, feedback: null, reason: 'cancellation_requested' } } },
      }),
      { uid: 'u1' }
    );
    expect(events).toEqual([
      {
        name: BILLING_EVENTS.CANCEL_REASON,
        uid: 'u1',
        properties: { interval: 'monthly', plan_scope: 'personal', feedback: 'unused' },
      },
    ]);
    expect(JSON.stringify(events)).not.toContain('Pat');
  });

  it('records the reason beside the cancellation when both come in one update', async () => {
    const sub = subscription({
      cancel_at_period_end: true,
      cancellation_details: { reason: 'cancellation_requested', feedback: 'too_expensive' },
    });
    const events = await billingEventsFor(
      envWith(),
      event('customer.subscription.updated', sub, {
        data: { object: sub, previous_attributes: { cancel_at_period_end: false, cancellation_details: { feedback: null } } },
      })
    );
    expect(events.map((e) => [e.name, e.properties.feedback])).toEqual([
      [BILLING_EVENTS.CANCELED, 'too_expensive'],
      [BILLING_EVENTS.CANCEL_REASON, 'too_expensive'],
    ]);
  });

  it('sends no reason when an update clears it or leaves it as it was', async () => {
    const cleared = subscription({ cancel_at_period_end: false, cancellation_details: { feedback: null } });
    expect(
      await billingEventsFor(
        envWith(),
        event('customer.subscription.updated', cleared, {
          data: { object: cleared, previous_attributes: { cancellation_details: { feedback: 'unused' } } },
        })
      )
    ).toEqual([]);

    const same = subscription({ cancel_at_period_end: true, cancellation_details: { feedback: 'unused', comment: 'later' } });
    expect(
      await billingEventsFor(
        envWith(),
        event('customer.subscription.updated', same, {
          data: { object: same, previous_attributes: { cancellation_details: { feedback: 'unused', comment: null } } },
        })
      )
    ).toEqual([]);
  });

  it('records the reason of a subscription cancelled outright with one', async () => {
    const outright = subscription({
      status: 'canceled',
      canceled_at: 1_800_000_000,
      ended_at: 1_800_000_001,
      cancellation_details: { reason: 'cancellation_requested', feedback: 'switched_service', comment: 'went elsewhere' },
    });
    const events = await billingEventsFor(envWith(), event('customer.subscription.deleted', outright));
    expect(events.map((e) => [e.name, e.properties.feedback ?? e.properties.reason])).toEqual([
      [BILLING_EVENTS.CANCELED, 'switched_service'],
      [BILLING_EVENTS.CANCEL_REASON, 'switched_service'],
      [BILLING_EVENTS.ENDED, 'cancellation_requested'],
    ]);
    expect(JSON.stringify(events)).not.toContain('elsewhere');
  });

  it('ends a subscription, and cancels it now when it was cancelled outright', async () => {
    const outright = subscription({
      status: 'canceled',
      canceled_at: 1_800_000_000,
      ended_at: 1_800_000_001,
      cancellation_details: { reason: 'cancellation_requested', feedback: null },
    });
    const events = await billingEventsFor(envWith(), event('customer.subscription.deleted', outright));
    expect(events.map((e) => [e.name, e.properties.ends ?? e.properties.reason])).toEqual([
      [BILLING_EVENTS.CANCELED, 'now'],
      [BILLING_EVENTS.ENDED, 'cancellation_requested'],
    ]);
  });

  it('only ends a subscription whose cancellation was scheduled or whose card gave out', async () => {
    const scheduled = subscription({
      status: 'canceled',
      cancel_at_period_end: true,
      canceled_at: 1_797_000_000,
      ended_at: 1_800_000_000,
      cancellation_details: { reason: 'cancellation_requested' },
    });
    expect((await billingEventsFor(envWith(), event('customer.subscription.deleted', scheduled))).map((e) => e.name)).toEqual([
      BILLING_EVENTS.ENDED,
    ]);

    const dunning = subscription({ status: 'canceled', cancellation_details: { reason: 'payment_failed' } });
    const [ended] = await billingEventsFor(envWith(), event('customer.subscription.deleted', dunning));
    expect(ended).toMatchObject({ name: BILLING_EVENTS.ENDED, properties: { reason: 'payment_failed' } });
  });

  it('refunds by what this refund added, not the running total', async () => {
    const charge = {
      customer: 'cus_1',
      amount_refunded: 5999,
      currency: 'cad',
      refunded: true,
      refunds: { data: [{ reason: 'requested_by_customer' }] },
      billing_details: { email: 'treasurer@club.example', name: 'Pat Treasurer' },
    };
    const events = await billingEventsFor(
      envWith(),
      event('charge.refunded', charge, { data: { object: charge, previous_attributes: { amount_refunded: 1000 } } })
    );
    expect(events).toEqual([
      {
        name: BILLING_EVENTS.REFUNDED,
        uid: 'u1',
        properties: { amount: 49.99, currency: 'CAD', full: true, reason: 'requested_by_customer', plan_scope: 'personal' },
      },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/treasurer|Pat/);
  });

  it('sends nothing for an account it cannot name', async () => {
    const events = await billingEventsFor(envWith(), event('charge.refunded', { customer: 'cus_stranger', amount_refunded: 100, currency: 'cad' }));
    expect(events).toEqual([]);
  });
});

describe('sendBillingAnalytics', () => {
  const session = { client_reference_id: 'u1', customer: 'cus_1', subscription: 'sub_1', amount_total: 599, currency: 'cad' };

  it('sends each event as zoom:<uid>, on the host of WEB_ORIGIN, at the Stripe event time', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    const sent = await sendBillingAnalytics(envWith(), event('checkout.session.completed', session), { subscription: subscription() }, { fetchImpl });

    expect(sent).toEqual([BILLING_EVENTS.STARTED]);
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(body.event).toBe('subscription_started');
    expect(body.timestamp).toBe(new Date(1_800_000_000 * 1000).toISOString());
    expect(body.uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(body.properties).toMatchObject({
      distinct_id: 'zoom:u1',
      $host: 'www.timer.simple-tech.app',
      livemode: true,
      stripe_event_type: 'checkout.session.completed',
    });
  });

  // A redelivery that gets past the webhook's marker (a 500 after this ran)
  // must not count the sale twice.
  it('gives the same Stripe event the same uuid every time', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    await sendBillingAnalytics(envWith(), event('checkout.session.completed', session), {}, { fetchImpl });
    await sendBillingAnalytics(envWith(), event('checkout.session.completed', session), {}, { fetchImpl });
    await sendBillingAnalytics(envWith(), event('checkout.session.completed', session, { id: 'evt_2' }), {}, { fetchImpl });
    const uuids = fetchImpl.mock.calls.map(([, init]) => JSON.parse(init.body).uuid);
    expect(uuids[0]).toBe(uuids[1]);
    expect(uuids[2]).not.toBe(uuids[0]);
  });

  it('files dev purchases under the dev host, which the test-account filter drops', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    const env = { ...envWith(), WEB_ORIGIN: 'https://www.timer-dev.simple-tech.app' };
    await sendBillingAnalytics(env, event('checkout.session.completed', session, { livemode: false }), {}, { fetchImpl });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).properties).toMatchObject({
      $host: 'www.timer-dev.simple-tech.app',
      livemode: false,
    });
  });

  it('never throws: not when PostHog is down, not when the event is nonsense', async () => {
    const down = vi.fn(async () => { throw new Error('posthog down'); });
    await expect(sendBillingAnalytics(envWith(), event('checkout.session.completed', session), {}, { fetchImpl: down })).resolves.toEqual([
      BILLING_EVENTS.STARTED,
    ]);
    await expect(sendBillingAnalytics(envWith(), null)).resolves.toEqual([]);
    await expect(sendBillingAnalytics(envWith(), { type: 'invoice.paid', data: { object: null } })).resolves.toEqual([]);
  });

  it('does nothing without a PostHog key', async () => {
    const fetchImpl = vi.fn();
    const env = { ...envWith(), POSTHOG_API_KEY: undefined };
    expect(await sendBillingAnalytics(env, event('checkout.session.completed', session), {}, { fetchImpl })).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
