import { createStripeClient, verifyStripeSignature } from './stripe.js';
import {
  entitlementStore,
  outranks,
  projectCurrentSubscription,
  projectSubscription,
  readEntitlement,
  writeEntitlement,
} from './entitlements.js';
import { rememberCustomer, lookupUidByCustomer } from './billing.js';
import { clubByCustomerKey, clubPendingKey } from './club-admin.js';
import { createClubForSubscriber, syncClubToSubscription } from './club-create.js';
import { json, methodNotAllowed, notConfigured } from './http.js';
import { sendBillingAnalytics } from './billing-analytics.js';
import { syncPlanProperty, syncClubPlanProperties, afterResponse } from './plan-property.js';

/**
 * POST /api/stripe/webhook — Stripe telling us a subscription changed.
 *
 * The only writer of entitlement records besides a hand grant.
 *
 * Order-independent on purpose. Stripe delivers events out of order and more
 * than once, so nothing here trusts the event body for the final state. Every
 * subscription event, and every paid invoice after the first, asks Stripe for
 * all of the customer's subscriptions and projects the one that is their plan
 * now into the record. Any two events for the same customer therefore converge
 * on the same answer whichever arrives last, also when they are about different
 * subscriptions (#336).
 *
 * Idempotency: each event id is remembered for 30 days once it has been fully
 * processed. A redelivery of a processed event is a 200 no-op. A failure
 * returns 500 without remembering, so Stripe retries.
 *
 * Analytics come last, once the event is remembered: the PostHog events the
 * payment means (worker/billing-analytics.js) and the `plan` person property
 * of everyone whose plan it moved (worker/plan-property.js). Neither can turn
 * the answer into a failure, and with `ctx` neither holds the response.
 */

const EVENT_TTL_SEC = 30 * 24 * 60 * 60;
const KEY_EVENT = (id) => `stripe:event:${id}`;

const SUBSCRIPTION_EVENTS = new Set([
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
]);

function idOf(ref) {
  return typeof ref === 'string' ? ref : (ref?.id ?? null);
}

/** The Zoom user a subscription belongs to, from metadata or the customer link. */
async function resolveUid(env, { metadata, customerId }) {
  const fromMeta = metadata?.uid;
  if (typeof fromMeta === 'string' && fromMeta) return fromMeta;
  return lookupUidByCustomer(env, customerId);
}

/**
 * Park what only checkout knows: what the buyer called their club, and an
 * address to reach them at.
 *
 * This is the first time the product stores an email address, and it is stored
 * here because this is the one moment it exists — leaving it in Stripe means
 * someone digs it out by hand later, from a dashboard the person minting clubs
 * may not even have access to.
 *
 * A human then runs `scripts/club-cli.mjs pending` over this prefix and calls
 * `createClubFromPending()`. Automating that is a one-line change: call the
 * same function from here.
 *
 * Skipped once the customer already owns a club, so a buyer who re-subscribes
 * after a lapse does not queue a second club for an operator to mistakenly mint.
 *
 * @returns {Promise<boolean>} whether a pending record was written
 */
async function rememberPendingClub(env, store, session, customerId, uid, now) {
  if (!customerId) return false;
  try {
    if (await store.get(clubByCustomerKey(customerId))) return false;
  } catch {
    // A read that failed must not cost us the record: fall through and write.
  }
  await store.put(
    clubPendingKey(customerId),
    JSON.stringify({
      uid: uid ?? null,
      clubName: session.metadata?.club_name ?? null,
      // Stripe collects this on its own page; we never ask for it ourselves.
      email: session.customer_details?.email ?? null,
      stripeCustomerId: customerId,
      checkoutSessionId: session.id ?? null,
      paidAt: now,
    })
  );
  return true;
}

/**
 * Create the buyer's club as part of the sale.
 *
 * Checkout is the one moment the club's name and an address to reach the buyer
 * both exist, and it is also the moment the buyer is paying attention — so the
 * club exists before they go looking for it, and nobody has to wait on an
 * operator. A failure here is never fatal to the sale: the caller falls back to
 * the pending record and the CLI, which is what that path is now for.
 *
 * @returns {Promise<boolean>} whether the club exists after this
 */
async function mintClubAtCheckout(env, stripe, session, customerId, uid, now) {
  if (!uid || !customerId) return false;
  try {
    const result = await createClubForSubscriber(env, {
      uid,
      clubName: session.metadata?.club_name ?? null,
      // Stripe collects this on its own page; we never ask for it ourselves.
      email: session.customer_details?.email ?? null,
      stripe,
      now,
    });
    if (!result.ok) {
      console.error(`Club creation at checkout refused for ${customerId}: ${result.error}`);
      return false;
    }
    return true;
  } catch (error) {
    console.error(`Club creation at checkout failed for ${customerId}:`, error?.message || error);
    return false;
  }
}

async function applySubscription(env, stripe, subscriptionId, hintUid, now) {
  const fresh = await stripe.retrieveSubscription(subscriptionId);
  const customerId = idOf(fresh.customer);
  const uid = hintUid || (await resolveUid(env, { metadata: fresh.metadata, customerId }));
  if (!uid) {
    console.error(`Stripe subscription ${subscriptionId} has no uid; cannot project`);
    return { applied: false, reason: 'no_uid' };
  }
  // The event can be about a subscription they have since replaced, so what is
  // stored is the plan they have now, not the one the event names.
  const listed = customerId ? await stripe.listSubscriptions(customerId) : [];
  const others = listed.filter((subscription) => subscription.id !== fresh.id);
  const projected = projectCurrentSubscription([fresh, ...others], now);
  await rememberCustomer(env, uid, customerId);
  await writeEntitlement(env, uid, projected);
  // The club is the unit of Pro, so the buyer's record is only half the answer:
  // without this a club stays entitled long after the subscription paying for
  // it has gone, and every device in it keeps its presets, branding and archive.
  await syncClubToSubscription(env, customerId, projected);
  return { applied: true, uid, subscription: fresh, customerId, projected };
}

/**
 * The record to store when there is no secret key to ask Stripe with: the
 * event's own copy, unless the stored record is about another subscription that
 * outranks it.
 */
async function projectFromEvent(env, uid, subscription, now) {
  const projected = projectSubscription(subscription, now);
  const stored = await readEntitlement(env, uid);
  const isOther = stored?.stripeSubscriptionId && stored.stripeSubscriptionId !== projected.stripeSubscriptionId;
  return isOther && outranks(stored, projected, now) ? stored : projected;
}

/**
 * The plan of the buyer and of everyone in the club their subscription pays
 * for, to PostHog. Never rejects.
 */
async function syncPlans(env, change, now, fetchImpl) {
  if (!change?.uid) return;
  const options = { now, ...(fetchImpl ? { fetchImpl } : {}) };
  await Promise.all([
    syncPlanProperty(env, change.uid, options),
    syncClubPlanProperties(env, change.customerId, change.projected, { ...options, skip: [change.uid] }),
  ]);
}

/**
 * @param {Request} request
 * @param {Object} env - STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, PROFILES/ENTITLEMENTS
 * @param {{stripe?: Object, now?: number, ctx?: {waitUntil: Function}, fetchImpl?: typeof fetch}} [deps]
 *   `fetchImpl` is PostHog's, for tests
 */
export async function handleStripeWebhook(request, env, deps = {}) {
  if (request.method !== 'POST') return methodNotAllowed();
  if (!env.STRIPE_WEBHOOK_SECRET) return notConfigured('Stripe webhook');
  const store = entitlementStore(env);
  if (!store) return notConfigured('Entitlement storage');

  const now = deps.now ?? Date.now();
  const rawBody = await request.text();
  const signature = request.headers.get('stripe-signature');
  if (!verifyStripeSignature(rawBody, signature, env.STRIPE_WEBHOOK_SECRET, Math.floor(now / 1000))) {
    return json({ error: 'Invalid signature' }, 400);
  }

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }
  if (!event?.id || typeof event.type !== 'string') return json({ error: 'Malformed event' }, 400);

  if (await store.get(KEY_EVENT(event.id))) {
    return json({ received: true, duplicate: true });
  }

  const stripe = deps.stripe ?? createStripeClient(env);
  const object = event.data?.object ?? {};
  // What analytics need from the processing below: who, the subscription as
  // re-fetched, whether a club was just minted, and whose plan moved.
  const analytics = { uid: null, subscription: null, minted: false };
  let planChange = null;
  let outcome = { applied: false, reason: 'ignored' };

  try {
    if (event.type === 'checkout.session.completed') {
      const uid = object.client_reference_id || object.metadata?.uid || null;
      const customerId = idOf(object.customer);
      if (uid && customerId) await rememberCustomer(env, uid, customerId);

      // Ahead of the club: creation copies the plan off the buyer's entitlement
      // record, so that record has to exist first.
      const subscriptionId = idOf(object.subscription);
      if (subscriptionId && stripe) {
        outcome = await applySubscription(env, stripe, subscriptionId, uid, now);
      }

      const minted = await mintClubAtCheckout(env, stripe, object, customerId, uid, now);
      // The operator path is now the exception rather than the rule: the
      // pending record is written only when creation could not happen, so
      // `scripts/club-cli.mjs pending` lists real failures instead of every sale.
      if (!minted) await rememberPendingClub(env, store, object, customerId, uid, now);
      analytics.minted = minted;
    } else if (SUBSCRIPTION_EVENTS.has(event.type)) {
      if (stripe && object.id) {
        outcome = await applySubscription(env, stripe, object.id, null, now);
      } else if (object.id) {
        // No secret key to re-fetch with: fall back to the event's own copy.
        const customerId = idOf(object.customer);
        const uid = await resolveUid(env, { metadata: object.metadata, customerId });
        if (uid) {
          const projected = await projectFromEvent(env, uid, object, now);
          await rememberCustomer(env, uid, customerId);
          await writeEntitlement(env, uid, projected);
          outcome = { applied: true, uid, customerId, projected };
        }
      }
    } else if (event.type === 'invoice.paid' && object.billing_reason !== 'subscription_create') {
      // Someone can still pay after Stripe gave up on the renewal. The
      // subscription stays canceled, so this may be the only event that says so.
      const subscriptionId = idOf(object.subscription ?? object.parent?.subscription_details?.subscription);
      if (subscriptionId && stripe) {
        outcome = await applySubscription(env, stripe, subscriptionId, null, now);
      }
    } else if (event.type === 'invoice.payment_failed') {
      // The subscription moves to past_due on its own and arrives as
      // customer.subscription.updated; this event is a signal, not state.
      console.log('Stripe payment failed for customer', idOf(object.customer));
    }

    await store.put(KEY_EVENT(event.id), '1', { expirationTtl: EVENT_TTL_SEC });
  } catch (error) {
    console.error(`Stripe webhook ${event.type} (${event.id}) failed:`, error?.message || error);
    return json({ error: 'Processing failed' }, 500);
  }

  if (outcome.applied) {
    analytics.uid = outcome.uid;
    analytics.subscription = outcome.subscription ?? null;
    planChange = { uid: outcome.uid, customerId: outcome.customerId ?? null, projected: outcome.projected ?? null };
  }
  const followUp = Promise.all([
    sendBillingAnalytics(env, event, analytics, deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    syncPlans(env, planChange, now, deps.fetchImpl),
  ]).catch((error) => console.error('Stripe webhook analytics failed:', error?.message || error));
  await afterResponse(deps.ctx, followUp);

  const reported = outcome.applied ? { applied: true, uid: outcome.uid } : { applied: false, reason: outcome.reason };
  return json({ received: true, ...reported });
}
