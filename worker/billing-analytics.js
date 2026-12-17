/**
 * What a Stripe webhook event means for the Pro funnel, as PostHog events.
 *
 * Before this the only purchase events came from the browser
 * (`checkout_started`, `checkout_completed`), so a renewal, a failed card, a
 * cancellation or a refund was invisible, and revenue could not be read in
 * PostHog at all. These are sent by the Worker, so no client, ad blocker or
 * Zoom Domain Allow List can stop them.
 *
 * | Event                         | Stripe event                                   |
 * |-------------------------------|------------------------------------------------|
 * | `subscription_started`        | `checkout.session.completed` with a subscription |
 * | `subscription_renewed`        | `invoice.paid`, billing_reason `subscription_cycle` |
 * | `subscription_payment_failed` | `invoice.payment_failed`                       |
 * | `subscription_canceled`       | `customer.subscription.updated` turning on a cancellation (`ends: period_end`), or `customer.subscription.deleted` of one cancelled outright (`ends: now`) |
 * | `subscription_reactivated`    | `customer.subscription.updated` turning a scheduled cancellation off |
 * | `subscription_cancel_reason`  | `customer.subscription.updated` recording why (`feedback`), or `customer.subscription.deleted` of one cancelled outright with a reason |
 * | `subscription_ended`          | `customer.subscription.deleted`                |
 * | `subscription_refunded`       | `charge.refunded`                              |
 *
 * `invoice.paid` and `charge.refunded` must be added to the Stripe endpoint by
 * hand (docs/BILLING.md); until they are, renewals and refunds are simply not
 * sent.
 *
 * Person: `zoom:<uid>`, the id both apps identify as, so a server event joins
 * the same person as their `checkout_started`. Never an email or a name: the
 * properties are numbers, Stripe ids that name no one (`promo_…`) and enums.
 *
 * Every event carries `$host` (from WEB_ORIGIN), so PostHog's test-account
 * filter drops dev purchases the way it drops dev page views, and `livemode`.
 * Its uuid is derived from the Stripe event id and its timestamp is the Stripe
 * event's, so a redelivery that gets this far records nothing twice.
 *
 * Nothing here can fail the webhook: `sendBillingAnalytics` never throws, and
 * the handler calls it only after the event is processed and remembered.
 */

import { capturePostHogEvent, deterministicEventUuid } from './posthog.js';
import { entitlementStore } from './entitlements.js';
import { clubByCustomerKey } from './club-admin.js';
import { lookupUidByCustomer } from './billing.js';
import { analyticsHost } from './plan-property.js';

export const BILLING_EVENTS = Object.freeze({
  STARTED: 'subscription_started',
  RENEWED: 'subscription_renewed',
  PAYMENT_FAILED: 'subscription_payment_failed',
  CANCELED: 'subscription_canceled',
  REACTIVATED: 'subscription_reactivated',
  CANCEL_REASON: 'subscription_cancel_reason',
  ENDED: 'subscription_ended',
  REFUNDED: 'subscription_refunded',
});

const LOOKUP_KEY_INTERVALS = Object.freeze({ pro_monthly: 'monthly', pro_yearly: 'yearly' });
const RECURRING_INTERVALS = Object.freeze({ month: 'monthly', year: 'yearly' });

// Stripe amounts are in the currency's smallest unit; these have no minor unit.
const ZERO_DECIMAL = new Set(['bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga', 'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf']);

// A month is at most 31 days and a year at least 365: anything past 40 is yearly.
const YEARLY_PERIOD_SEC = 40 * 24 * 60 * 60;

function idOf(ref) {
  return typeof ref === 'string' ? ref : (ref?.id ?? null);
}

/** `monthly` / `yearly` from a Stripe price object, or null. */
export function intervalOfPrice(price) {
  if (!price || typeof price !== 'object') return null;
  return LOOKUP_KEY_INTERVALS[price.lookup_key] ?? RECURRING_INTERVALS[price.recurring?.interval] ?? null;
}

/** The interval of a subscription (either API shape). */
export function intervalOfSubscription(subscription) {
  return intervalOfPrice(subscription?.items?.data?.[0]?.price);
}

/**
 * The interval an invoice bills. Before API 2025-03 a line carries its price;
 * after, only a price id, so the line's period decides.
 */
export function intervalOfInvoice(invoice) {
  const line = invoice?.lines?.data?.[0];
  const fromPrice = intervalOfPrice(line?.price);
  if (fromPrice) return fromPrice;
  const { start, end } = line?.period ?? {};
  if (typeof start === 'number' && typeof end === 'number' && end > start) {
    return end - start > YEARLY_PERIOD_SEC ? 'yearly' : 'monthly';
  }
  return null;
}

/** Major units (59.99), so a PostHog sum is money. Null when Stripe gave none. */
export function majorUnits(amount, currency) {
  if (typeof amount !== 'number') return null;
  const divisor = ZERO_DECIMAL.has(String(currency || '').toLowerCase()) ? 1 : 100;
  return Math.round((amount / divisor) * 100) / 100;
}

/**
 * The promotion code (`promo_…`) a session, subscription or invoice was
 * discounted with, or null. Only an id: a customer-facing code a buyer typed
 * is not sent, though it names no one either.
 */
export function promotionCodeOf(...objects) {
  for (const object of objects) {
    if (!object || typeof object !== 'object') continue;
    const candidates = [
      ...(Array.isArray(object.discounts) ? object.discounts : []),
      object.discount,
      ...(object.total_details?.breakdown?.discounts ?? []).map((entry) => entry?.discount),
    ];
    for (const discount of candidates) {
      if (!discount || typeof discount !== 'object') continue;
      const promo = idOf(discount.promotion_code);
      if (promo) return promo;
    }
  }
  return null;
}

function isoFromSeconds(seconds) {
  return typeof seconds === 'number' ? new Date(seconds * 1000).toISOString() : null;
}

function currencyOf(object) {
  return typeof object?.currency === 'string' ? object.currency.toUpperCase() : null;
}

/** The uid a subscription invoice names in its metadata (either API shape). */
function invoiceUid(invoice) {
  const meta =
    invoice?.subscription_details?.metadata ??
    invoice?.parent?.subscription_details?.metadata ??
    invoice?.lines?.data?.[0]?.metadata ??
    null;
  return typeof meta?.uid === 'string' && meta.uid ? meta.uid : null;
}

async function resolveUid(env, { uid, metadata, customerId }) {
  if (uid) return uid;
  if (typeof metadata?.uid === 'string' && metadata.uid) return metadata.uid;
  if (!customerId) return null;
  return (await lookupUidByCustomer(env, customerId).catch(() => null)) ?? null;
}

/** `club` when the customer's money pays for a club, `personal` when not. */
async function planScope(env, customerId, { minted = false } = {}) {
  if (minted) return 'club';
  const store = entitlementStore(env);
  if (!store || !customerId) return 'personal';
  try {
    return (await store.get(clubByCustomerKey(customerId))) ? 'club' : 'personal';
  } catch {
    return null;
  }
}

/**
 * Whether a subscription that just ended was cancelled outright rather than at
 * the end of a period someone asked to stop at. Stripe sets `canceled_at` when
 * the cancellation is requested, so outright means the two are moments apart.
 */
function endedOutright(subscription) {
  if (subscription?.cancellation_details?.reason !== 'cancellation_requested') return false;
  const { canceled_at: canceledAt, ended_at: endedAt } = subscription;
  if (typeof canceledAt === 'number' && typeof endedAt === 'number') return endedAt - canceledAt <= 60;
  return !subscription.cancel_at_period_end && subscription.cancel_at == null;
}

/** What a subscription update did to its cancellation: 'scheduled', 'withdrawn' or null. */
function cancellationChange(subscription, previous) {
  if (!previous || typeof previous !== 'object') return null;
  const scheduledNow = Boolean(subscription?.cancel_at_period_end) || subscription?.cancel_at != null;
  let scheduledBefore = null;
  if ('cancel_at_period_end' in previous || 'cancel_at' in previous) {
    const periodEnd = 'cancel_at_period_end' in previous ? Boolean(previous.cancel_at_period_end) : Boolean(subscription?.cancel_at_period_end);
    const at = 'cancel_at' in previous ? previous.cancel_at : subscription?.cancel_at;
    scheduledBefore = periodEnd || at != null;
  }
  if (scheduledBefore === null || scheduledBefore === scheduledNow) return null;
  return scheduledNow ? 'scheduled' : 'withdrawn';
}

/**
 * The cancellation reason an update just recorded: Stripe's fixed list
 * (too_expensive, unused, switched_service, …), never the free-text `comment`.
 * Null unless this update set or changed it.
 */
function feedbackGiven(subscription, previous) {
  if (!previous || typeof previous !== 'object' || !('cancellation_details' in previous)) return null;
  const now = subscription?.cancellation_details?.feedback ?? null;
  const before = previous.cancellation_details?.feedback ?? null;
  return now && now !== before ? now : null;
}

/**
 * Turn one processed Stripe event into the PostHog events it means.
 *
 * @param {Object} env
 * @param {Object} event - the Stripe event
 * @param {{uid?: string|null, subscription?: Object|null, minted?: boolean}} [context]
 *   what the webhook already knows: the uid it applied, the subscription it
 *   re-fetched, whether it just minted a club
 * @returns {Promise<Array<{name: string, uid: string, properties: Object}>>}
 */
export async function billingEventsFor(env, event, context = {}) {
  const object = event?.data?.object ?? {};
  const customerId = idOf(object.customer);
  const out = [];
  const push = (name, uid, properties) => {
    if (uid) out.push({ name, uid, properties });
  };

  switch (event?.type) {
    case 'checkout.session.completed': {
      if (!idOf(object.subscription)) break;
      const subscription = context.subscription ?? null;
      const uid = await resolveUid(env, {
        uid: context.uid ?? object.client_reference_id ?? null,
        metadata: object.metadata,
        customerId,
      });
      push(BILLING_EVENTS.STARTED, uid, {
        interval: intervalOfSubscription(subscription),
        amount: majorUnits(object.amount_total, object.currency),
        currency: currencyOf(object),
        promotion_code: promotionCodeOf(object, subscription),
        plan_scope: await planScope(env, customerId, { minted: context.minted }),
        status: subscription?.status ?? null,
        payment_status: object.payment_status ?? null,
      });
      break;
    }

    case 'invoice.paid': {
      if (object.billing_reason !== 'subscription_cycle') break;
      const uid = await resolveUid(env, { uid: invoiceUid(object), customerId });
      push(BILLING_EVENTS.RENEWED, uid, {
        interval: intervalOfInvoice(object),
        amount: majorUnits(object.amount_paid, object.currency),
        currency: currencyOf(object),
        promotion_code: promotionCodeOf(object),
        plan_scope: await planScope(env, customerId),
      });
      break;
    }

    case 'invoice.payment_failed': {
      const uid = await resolveUid(env, { uid: invoiceUid(object), customerId });
      push(BILLING_EVENTS.PAYMENT_FAILED, uid, {
        interval: intervalOfInvoice(object),
        amount: majorUnits(object.amount_due, object.currency),
        currency: currencyOf(object),
        // subscription_create: the first payment never went through;
        // subscription_cycle: a renewal bounced, and the 7-day grace starts.
        billing_reason: object.billing_reason ?? null,
        attempt_count: typeof object.attempt_count === 'number' ? object.attempt_count : null,
        will_retry: object.next_payment_attempt != null,
        plan_scope: await planScope(env, customerId),
      });
      break;
    }

    case 'customer.subscription.updated': {
      const previous = event.data?.previous_attributes;
      const change = cancellationChange(object, previous);
      const reason = feedbackGiven(object, previous);
      if (!change && !reason) break;
      const uid = await resolveUid(env, { uid: context.uid, metadata: object.metadata, customerId });
      const base = { interval: intervalOfSubscription(object), plan_scope: await planScope(env, customerId) };
      if (change === 'scheduled') {
        const periodEnd = object.current_period_end ?? object.items?.data?.[0]?.current_period_end ?? null;
        push(BILLING_EVENTS.CANCELED, uid, {
          ...base,
          ends: 'period_end',
          ends_at: isoFromSeconds(object.cancel_at ?? periodEnd),
          // Stripe's fixed list (too_expensive, unused, …). Never `comment`,
          // which is free text a buyer typed.
          feedback: object.cancellation_details?.feedback ?? null,
        });
      } else if (change === 'withdrawn') {
        push(BILLING_EVENTS.REACTIVATED, uid, base);
      }
      // The customer portal schedules the cancellation first and records the
      // reason in a second update a moment later, so `feedback` above is
      // usually null. This event carries the reason whenever it arrives.
      if (reason) push(BILLING_EVENTS.CANCEL_REASON, uid, { ...base, feedback: reason });
      break;
    }

    case 'customer.subscription.deleted': {
      const uid = await resolveUid(env, { uid: context.uid, metadata: object.metadata, customerId });
      const base = { interval: intervalOfSubscription(object), plan_scope: await planScope(env, customerId) };
      if (endedOutright(object)) {
        push(BILLING_EVENTS.CANCELED, uid, {
          ...base,
          ends: 'now',
          ends_at: isoFromSeconds(object.ended_at ?? object.canceled_at),
          feedback: object.cancellation_details?.feedback ?? null,
        });
        // A deletion carries no previous_attributes: its reason, if any, is final here.
        const reason = object.cancellation_details?.feedback;
        if (reason) push(BILLING_EVENTS.CANCEL_REASON, uid, { ...base, feedback: reason });
      }
      push(BILLING_EVENTS.ENDED, uid, {
        ...base,
        // cancellation_requested, payment_failed (dunning gave up) or payment_disputed.
        reason: object.cancellation_details?.reason ?? null,
      });
      break;
    }

    case 'charge.refunded': {
      const uid = await resolveUid(env, { metadata: object.metadata, customerId });
      const previous = event.data?.previous_attributes?.amount_refunded;
      const refunded = typeof object.amount_refunded === 'number' ? object.amount_refunded : null;
      // amount_refunded is cumulative; this event's refund is what it grew by.
      const delta = refunded === null ? null : refunded - (typeof previous === 'number' ? previous : 0);
      push(BILLING_EVENTS.REFUNDED, uid, {
        amount: majorUnits(delta, object.currency),
        currency: currencyOf(object),
        full: Boolean(object.refunded),
        reason: object.refunds?.data?.[0]?.reason ?? null,
        plan_scope: await planScope(env, customerId),
      });
      break;
    }

    default:
      break;
  }
  return out;
}

/**
 * Send the PostHog events one Stripe event means. Never throws, never
 * rejects: the caller has already answered Stripe's question, and analytics
 * must not change that answer.
 *
 * @param {Object} env
 * @param {Object} event
 * @param {Object} [context] - see billingEventsFor
 * @param {{fetchImpl?: typeof fetch}} [options]
 * @returns {Promise<string[]>} the names of the events sent
 */
export async function sendBillingAnalytics(env, event, context = {}, { fetchImpl } = {}) {
  if (!env?.POSTHOG_API_KEY) return [];
  try {
    const events = await billingEventsFor(env, event, context);
    const timestamp = isoFromSeconds(event.created) ?? undefined;
    const host = analyticsHost(env);
    await Promise.all(
      events.map(async ({ name, uid, properties }) =>
        capturePostHogEvent(
          env,
          name,
          {
            distinct_id: `zoom:${uid}`,
            ...properties,
            livemode: typeof event.livemode === 'boolean' ? event.livemode : null,
            stripe_event_type: event.type,
            $host: host,
          },
          {
            uuid: await deterministicEventUuid(`stripe:${event.id}:${name}`),
            timestamp,
            ...(fetchImpl ? { fetchImpl } : {}),
          }
        )
      )
    );
    return events.map((e) => e.name);
  } catch (error) {
    console.error(`Billing analytics for ${event?.type} (${event?.id}) failed:`, error?.message || error);
    return [];
  }
}
