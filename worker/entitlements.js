/**
 * What a user is allowed to use, and where that answer comes from.
 *
 * Paid tier = settings that follow you between devices + custom card artwork.
 * The timer itself is free, always.
 *
 * Stored server-side only. The profile document is client-writable with a
 * session token, so an entitlement flag in there would be a flag the client
 * sets on itself. These records are written by the Stripe webhook and by
 * hand (grants); no request handler lets a client touch them.
 *
 * Storage: a KV namespace bound as ENTITLEMENTS, falling back to PROFILES with
 * distinct key prefixes. Same Worker, same trust: the prefixes are what keep
 * the profile handler (which only ever reads `profile:zoom:<uid>`) away from
 * these keys. Binding a dedicated namespace later needs no code change.
 */

export const PLAN_FREE = 'free';
export const PLAN_PRO = 'pro';

/** After a failed renewal, keep the paid features this long before locking. */
export const PAST_DUE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const KEY_ENTITLEMENT = (uid) => `entitlement:zoom:${uid}`;
const KEY_GRANT = (uid) => `grant:zoom:${uid}`;
const KEY_CLUB = (clubId) => `club:${clubId}`;

/** @param {Object} env */
export function entitlementStore(env) {
  return env.ENTITLEMENTS ?? env.PROFILES ?? null;
}

/**
 * Enforcement is on unless the environment says "0". Dev runs with it off
 * until launch so testers are never locked out, while the UI still shows the
 * upgrade path for anyone on the free plan (the client keys on `plan`, the
 * server keys on `entitled`).
 */
export function isEnforced(env) {
  return env.ENTITLEMENT_ENFORCE !== '0';
}

const FREE = Object.freeze({
  plan: PLAN_FREE,
  status: null,
  entitled: false,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  source: 'none',
});

/**
 * Whether a stored subscription record still grants access at `now`.
 *
 * `active` and `trialing` obviously do. `past_due` keeps access for a grace
 * period past the period end so a bounced card does not lock someone out
 * minutes before their club meets. `canceled` keeps access until the paid-for
 * period runs out. Everything else (`unpaid`, `incomplete`, `paused`) does not.
 */
export function subscriptionGrantsAccess(record, now = Date.now()) {
  if (!record || typeof record !== 'object') return false;
  const periodEnd = typeof record.currentPeriodEnd === 'number' ? record.currentPeriodEnd : null;
  switch (record.status) {
    case 'active':
    case 'trialing':
      return true;
    case 'past_due':
      return periodEnd === null ? true : now < periodEnd + PAST_DUE_GRACE_MS;
    case 'canceled':
      return periodEnd !== null && now < periodEnd;
    default:
      return false;
  }
}

async function readJson(store, key) {
  try {
    return (await store.get(key, 'json')) ?? null;
  } catch {
    return null;
  }
}

/**
 * Resolve the caller's entitlement.
 *
 * Never throws and never rejects: this runs inside the session endpoint on
 * every app load, and a KV hiccup must degrade to "free", not to an error the
 * app has to handle.
 *
 * @param {Object} env
 * @param {string|null|undefined} uid
 * @param {number} [now]
 * @returns {Promise<{plan: string, status: string|null, entitled: boolean,
 *   currentPeriodEnd: number|null, cancelAtPeriodEnd: boolean, source: string, owes?: true}>}
 */
export async function resolveEntitlement(env, uid, now = Date.now()) {
  const enforced = isEnforced(env);
  const unenforced = (base) => (enforced ? base : { ...base, entitled: true, source: base.entitled ? base.source : 'unenforced' });

  if (!uid || typeof uid !== 'string') return unenforced({ ...FREE });

  const store = entitlementStore(env);
  if (!store) return unenforced({ ...FREE });

  const [record, grant] = await Promise.all([
    readJson(store, KEY_ENTITLEMENT(uid)),
    readJson(store, KEY_GRANT(uid)),
  ]);

  if (record && subscriptionGrantsAccess(record, now)) {
    return {
      plan: PLAN_PRO,
      status: record.status,
      entitled: true,
      currentPeriodEnd: record.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: Boolean(record.cancelAtPeriodEnd),
      source: 'subscription',
    };
  }

  // A grant is a hand-written comp: the owner, testers, a club that helped.
  // Optional expiry; no expiry means "until removed".
  if (grant && (typeof grant.exp !== 'number' || grant.exp > now)) {
    return {
      plan: PLAN_PRO,
      status: 'granted',
      entitled: true,
      currentPeriodEnd: typeof grant.exp === 'number' ? grant.exp : null,
      cancelAtPeriodEnd: false,
      source: 'grant',
    };
  }

  // A lapsed subscription is still worth reporting: the client can say
  // "your plan ended on …" instead of pretending it never existed.
  if (record) {
    return unenforced({
      plan: PLAN_FREE,
      status: record.status ?? null,
      entitled: false,
      currentPeriodEnd: record.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: Boolean(record.cancelAtPeriodEnd),
      source: 'none',
      // Only here: a lapsed club looks the same, but its bill is not theirs.
      ...(record.status === 'past_due' ? { owes: true } : {}),
    });
  }

  return unenforced({ ...FREE });
}

// ---------------------------------------------------------------------------
// Clubs: the same question, asked of a club instead of a person
// ---------------------------------------------------------------------------

/**
 * Read a club record. Never throws, for the same reason resolveEntitlement
 * doesn't: this runs on app load and a KV hiccup must degrade to "no club".
 *
 * @param {Object} env
 * @param {string|null|undefined} clubId
 * @returns {Promise<Object|null>}
 */
export async function readClubRecord(env, clubId) {
  if (!clubId || typeof clubId !== 'string') return null;
  const store = entitlementStore(env);
  if (!store) return null;
  return readJson(store, KEY_CLUB(clubId));
}

/**
 * Turn an already-read club record into an entitlement.
 *
 * Deliberately the same `subscriptionGrantsAccess` rules that govern users, so
 * grace and lapse behave identically whether the money is attached to a person
 * or to a club: active/trialing always, past_due for the 7-day grace, canceled
 * until the paid period ends.
 */
function clubEntitlement(env, club, now = Date.now()) {
  const enforced = isEnforced(env);
  const unenforced = (base) => (enforced ? base : { ...base, entitled: true, source: base.entitled ? base.source : 'unenforced' });

  if (!club || typeof club !== 'object') return unenforced({ ...FREE });

  if (subscriptionGrantsAccess(club, now)) {
    return {
      plan: PLAN_PRO,
      status: club.status,
      entitled: true,
      currentPeriodEnd: club.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: Boolean(club.cancelAtPeriodEnd),
      source: 'club',
    };
  }

  // A lapsed club is still worth reporting: the device can say "Downtown
  // Speakers' Pro has ended" rather than pretending it never joined one.
  return unenforced({
    plan: PLAN_FREE,
    status: club.status ?? null,
    entitled: false,
    currentPeriodEnd: club.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: Boolean(club.cancelAtPeriodEnd),
    source: 'none',
  });
}

/**
 * Resolve a club's entitlement, the way resolveEntitlement resolves a user's.
 *
 * @param {Object} env
 * @param {string|null|undefined} clubId
 * @param {number} [now]
 */
export async function resolveClubEntitlement(env, clubId, now = Date.now()) {
  return clubEntitlement(env, await readClubRecord(env, clubId), now);
}

/**
 * What the caller may use, given whichever credentials the request carried.
 *
 * Either one entitles. The club is read here, at request time, and never
 * projected into `entitlement:zoom:<uid>` — writing it there would be the
 * cheapest way to leave gating untouched, and is exactly why we don't: a device
 * that leaves the club, or a club that lapses, would leave behind a record
 * granting Pro indefinitely until something went back to reconcile it. Reading
 * both every time means leaving or lapsing lands on the very next call.
 *
 * @param {Object} env
 * @param {{uid?: string|null, clubId?: string|null, club?: Object|null}} claims
 * @param {number} [now]
 * @returns {Promise<Object>} an entitlement, plus `club: {id, name}|null`
 */
export async function resolveAccess(env, { uid = null, clubId = null, club = null } = {}, now = Date.now()) {
  const record = club ?? (clubId ? await readClubRecord(env, clubId) : null);

  const [userEnt, clubEnt] = await Promise.all([
    resolveEntitlement(env, uid, now),
    Promise.resolve(clubId ? clubEntitlement(env, record, now) : clubEntitlement(env, null, now)),
  ]);

  // Whichever credential actually grants Pro describes the plan. The user's own
  // subscription wins ties: it is the one they can manage, and the one the
  // billing portal belongs to.
  const grantsPro = (e) => e.plan === PLAN_PRO && e.entitled;
  const hasHistory = (e) => e.status !== null || e.currentPeriodEnd !== null;
  const primary = grantsPro(userEnt)
    ? userEnt
    : grantsPro(clubEnt)
      ? clubEnt
      : hasHistory(userEnt)
        ? userEnt
        : hasHistory(clubEnt)
          ? clubEnt
          : userEnt;

  return {
    ...primary,
    entitled: userEnt.entitled || clubEnt.entitled,
    club: record && clubId ? { id: clubId, name: record.name ?? null } : null,
  };
}

/**
 * Whether the period Stripe has a subscription in is still owed for. Stripe
 * moves the period forward at renewal, before the payment, and leaves it there
 * when the payment fails (#339).
 *
 * The latest invoice says so, also for someone who canceled while owing. It is
 * only an id in an event's own copy, and then the status and Stripe's reason
 * for canceling have to do.
 */
function periodIsUnpaid(subscription) {
  const status = subscription?.status;
  if (status !== 'past_due' && status !== 'canceled') return false;
  const invoiceStatus = subscription.latest_invoice?.status;
  if (invoiceStatus) return invoiceStatus !== 'paid';
  return status === 'past_due' || subscription.cancellation_details?.reason === 'payment_failed';
}

/**
 * Turn a Stripe subscription object into the record we store.
 *
 * `currentPeriodEnd` is the end of the last period paid for: where the current
 * one starts, while that is unpaid. Everything that counts from it (the grace
 * period, a canceled plan's last day, the club's countdown) relies on that.
 *
 * Accepts both shapes Stripe has used: the period on the subscription (API
 * versions before 2025-03) and on each subscription item (after). Seconds in,
 * milliseconds out.
 *
 * @param {Object} subscription - Stripe Subscription
 * @param {number} [now]
 */
export function projectSubscription(subscription, now = Date.now()) {
  const item = subscription?.items?.data?.[0] ?? null;
  const period = (edge) => [subscription?.[edge], item?.[edge]].find((value) => typeof value === 'number') ?? null;
  const unpaidSince = periodIsUnpaid(subscription) ? period('current_period_start') : null;
  const paidUntilSec = unpaidSince ?? period('current_period_end');
  const customer = subscription?.customer;

  return {
    plan: PLAN_PRO,
    status: typeof subscription?.status === 'string' ? subscription.status : 'unknown',
    currentPeriodEnd: paidUntilSec === null ? null : paidUntilSec * 1000,
    cancelAtPeriodEnd: Boolean(subscription?.cancel_at_period_end),
    stripeCustomerId: typeof customer === 'string' ? customer : (customer?.id ?? null),
    stripeSubscriptionId: subscription?.id ?? null,
    priceLookupKey: item?.price?.lookup_key ?? null,
    updatedAt: now,
  };
}

/**
 * How strong a claim a subscription's record has to be the plan, for someone
 * who has more than one.
 *
 * A canceled one ranks with the unpaid ones even while it still grants access:
 * it is over, so one they can still pay for is the better plan.
 */
function standing(record, now) {
  switch (record.status) {
    case 'active':
    case 'trialing':
      return record.cancelAtPeriodEnd ? 3 : 4;
    case 'past_due':
      return subscriptionGrantsAccess(record, now) ? 2 : 1;
    // Never paid for at all.
    case 'incomplete':
    case 'incomplete_expired':
      return 0;
    default:
      return 1;
  }
}

/** Whether record `a` describes the plan better than record `b`. A tie is no. */
export function outranks(a, b, now = Date.now()) {
  return standing(a, now) > standing(b, now);
}

/**
 * The record for a customer, out of all their Stripe subscriptions: the best
 * standing, then the one that ended last (or, still open, was bought last).
 *
 * @param {Object[]} subscriptions - Stripe Subscriptions, at least one
 * @param {number} [now]
 */
export function projectCurrentSubscription(subscriptions, now = Date.now()) {
  const latest = (subscription) => subscription.ended_at ?? subscription.created ?? 0;
  const [current] = [...subscriptions].sort(
    (a, b) =>
      standing(projectSubscription(b, now), now) - standing(projectSubscription(a, now), now) || latest(b) - latest(a)
  );
  return projectSubscription(current, now);
}

/** The stored subscription record of a user, or null. Says nothing about access: see resolveEntitlement. */
export async function readEntitlement(env, uid) {
  const store = entitlementStore(env);
  if (!store || !uid) return null;
  return readJson(store, KEY_ENTITLEMENT(uid));
}

/** Persist a projected record for a user. */
export async function writeEntitlement(env, uid, record) {
  const store = entitlementStore(env);
  if (!store || !uid) return false;
  await store.put(KEY_ENTITLEMENT(uid), JSON.stringify(record));
  return true;
}

export const entitlementKey = KEY_ENTITLEMENT;
export const grantKey = KEY_GRANT;
export const clubKey = KEY_CLUB;
