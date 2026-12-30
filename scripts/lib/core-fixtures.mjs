/**
 * Made-up KV records and Stripe subscriptions for the core-db and reconcile tests (#244).
 * Shapes follow what the Worker writes (worker/entitlements.js, worker/billing.js,
 * worker/club-admin.js, worker/contact.js, worker/seen.js). Part of the #244 oracle.
 */

export const DAY = 24 * 60 * 60 * 1000;
export const NOW = 1_800_000_000_000;
export const PERIOD_END = NOW + 20 * DAY;

/** A snapshot as readSnapshot returns it, from { key: record } (objects stored as JSON). */
export function snapshotOf(records, takenAt = NOW) {
  return {
    takenAt,
    entries: Object.entries(records).map(([key, value]) => ({
      key,
      value: typeof value === 'string' ? value : JSON.stringify(value),
      expiration: null,
      metadata: null,
    })),
    unknown: [],
  };
}

/** An account: first seen, and its Zoom email and name when given. */
export function account(uid, { email = null, firstName = 'Ana', lastName = 'Example' } = {}) {
  return {
    [`seen:zoom:${uid}`]: { firstSeen: NOW - 90 * DAY },
    ...(email ? { [`contact:zoom:${uid}`]: { email, firstName, lastName, updatedAt: NOW - 10 * DAY } } : {}),
  };
}

/** Both Stripe customer links, as linkCustomer writes them. */
export function customerLinks(uid, customerId) {
  return {
    [`stripe:customer:${customerId}`]: uid,
    [`stripe:customer-by-uid:zoom:${uid}`]: customerId,
  };
}

/** The Pro record the webhook projects from a subscription. */
export function entitlement(uid, customerId, subscriptionId, { status = 'active', periodEnd = PERIOD_END, lookupKey = 'pro_yearly' } = {}) {
  return {
    [`entitlement:zoom:${uid}`]: {
      plan: 'pro',
      status,
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: false,
      stripeCustomerId: customerId,
      stripeSubscriptionId: subscriptionId,
      priceLookupKey: lookupKey,
      updatedAt: NOW - DAY,
    },
  };
}

/** A subscription as Stripe's API returns it. */
export function stripeSubscription(id, customerId, uid, { status = 'active', periodEnd = PERIOD_END, lookupKey = 'pro_yearly' } = {}) {
  const periodEndSec = Math.floor(periodEnd / 1000);
  return {
    id,
    object: 'subscription',
    customer: customerId,
    status,
    current_period_end: periodEndSec,
    cancel_at_period_end: false,
    metadata: { uid },
    items: { data: [{ price: { lookup_key: lookupKey }, current_period_end: periodEndSec }] },
  };
}

/** A club record with its code, customer and billing email indexes. */
export function club(id, { code, owner = null, customerId = null, billingEmail = null, name = 'Downtown Speakers', status = 'active', periodEnd = PERIOD_END } = {}) {
  return {
    [`club:${id}`]: {
      name,
      code,
      ver: 1,
      kit: null,
      stripeCustomerId: customerId,
      billingEmail,
      plan: 'pro',
      status,
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: false,
      timezone: 'America/New_York',
      ownerUid: owner,
      createdAt: NOW - 60 * DAY,
    },
    [`club-by-code:${code}`]: id,
    ...(customerId ? { [`club-by-customer:${customerId}`]: id } : {}),
    ...(billingEmail ? { [`club-by-email:${billingEmail}`]: id } : {}),
  };
}

/** A live member row and the account's club-of pointer. */
export function member(clubId, uid, { role = 'member', displayName = 'Ben Member', index = true } = {}) {
  return {
    [`club-member:${clubId}:zoom:${uid}`]: { role, displayName, addedAt: NOW - 30 * DAY },
    ...(index ? { [`club-of:zoom:${uid}`]: { clubId, at: NOW - 30 * DAY } } : {}),
  };
}

/** A blocked row: no role, no pointer. */
export function blocked(clubId, uid, { displayName = 'Carl Blocked' } = {}) {
  return {
    [`club-member:${clubId}:zoom:${uid}`]: { displayName, blockedAt: NOW - 5 * DAY, blockedBy: { type: 'member', uid: 'someone' } },
  };
}

/**
 * A paying club owner, all records in agreement: account, customer links, Pro record,
 * club with indexes, admin row and pointer, and the Stripe subscription.
 */
export function paidClub({ clubId, code, uid, customerId, subscriptionId, email, billingEmail, status = 'active', periodEnd = PERIOD_END }) {
  return {
    records: {
      ...account(uid, { email, firstName: 'Olivia', lastName: 'Owner' }),
      ...customerLinks(uid, customerId),
      ...entitlement(uid, customerId, subscriptionId, { status, periodEnd }),
      ...club(clubId, { code, owner: uid, customerId, billingEmail, status, periodEnd }),
      ...member(clubId, uid, { role: 'admin', displayName: 'Olivia Owner' }),
    },
    stripe: [stripeSubscription(subscriptionId, customerId, uid, { status, periodEnd })],
  };
}

/** A paying individual: account, links, Pro record and the Stripe subscription. */
export function paidSolo({ uid, customerId, subscriptionId, email = null, status = 'active', periodEnd = PERIOD_END }) {
  return {
    records: {
      ...account(uid, { email, firstName: 'Sam', lastName: 'Solo' }),
      ...customerLinks(uid, customerId),
      ...entitlement(uid, customerId, subscriptionId, { status, periodEnd }),
    },
    stripe: [stripeSubscription(subscriptionId, customerId, uid, { status, periodEnd })],
  };
}

/**
 * A world where everything agrees: a paid club with a member and a blocked row, a solo
 * subscriber with an old canceled subscription, a free account, a grant, and keys the
 * core tables don't hold.
 */
export function healthyWorld() {
  const owned = paidClub({
    clubId: 'club_ok',
    code: 'DTSP7K2QM9',
    uid: 'u_ok',
    customerId: 'cus_ok',
    subscriptionId: 'sub_ok',
    email: 'olivia.owner@example.com',
    billingEmail: 'treasurer@downtown.example',
  });
  const solo = paidSolo({ uid: 'u_solo', customerId: 'cus_solo', subscriptionId: 'sub_solo', email: 'sam.solo@example.com' });
  return {
    records: {
      ...owned.records,
      ...account('u_member', { email: 'ben.member@example.com', firstName: 'Ben', lastName: 'Member' }),
      ...member('club_ok', 'u_member'),
      ...account('u_blocked'),
      ...blocked('club_ok', 'u_blocked'),
      ...solo.records,
      ...account('u_free', { email: 'fay.free@example.com', firstName: 'Fay', lastName: 'Free' }),
      ...account('u_comp'),
      'grant:zoom:u_comp': { reason: 'tester', exp: NOW + 100 * DAY },
      'profile:zoom:u_ok': { timing: {} },
      'meeting:club_ok:99999-999:m1': { title: 'Weekly' },
    },
    stripe: [
      ...owned.stripe,
      ...solo.stripe,
      stripeSubscription('sub_solo_old', 'cus_solo', 'u_solo', { status: 'canceled', periodEnd: NOW - 200 * DAY }),
    ],
  };
}

/** Names and emails in the made-up data, none of which a report may print. */
export const PERSONAL = [/@/, /\bOlivia\b/, /\bBen\b/, /\bCarl\b/, /\bSam\b/, /\bFay\b/, /Downtown Speakers/];
