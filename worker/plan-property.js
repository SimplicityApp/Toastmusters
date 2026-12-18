/**
 * The `plan` person property in PostHog (#245), set by the server whenever
 * something it controls changes what an account is entitled to.
 *
 * Server-side on purpose. The client knows the plan too, but a client event can
 * be blocked (Zoom for Windows blocked every analytics host for four months,
 * #195) and is only sent when someone opens the app, so the person a payment,
 * a lapse or a club removal happened to would keep the old plan until their
 * next visit, or forever.
 *
 * What it sets, on the person `zoom:<uid>` (the id both apps identify as):
 *
 * | Property     | Values                                                    |
 * |--------------|-----------------------------------------------------------|
 * | `plan`       | `pro` or `free`                                           |
 * | `pro_source` | `personal` (their own subscription), `club` (a club they |
 * |              | joined), `grant` (a hand-written comp); null on `free`    |
 * | `pro_status` | the subscription's status (`active`, `past_due`,          |
 * |              | `canceled` until the paid period ends, …), `granted`;     |
 * |              | null on `free`                                            |
 *
 * Off production these are `dev_plan`, `dev_pro_source` and `dev_pro_status`.
 * Dev and production share PostHog persons (a Zoom uid is the same account in
 * both apps), and a test purchase on dev must not make a real person look Pro.
 *
 * Callers: the Stripe webhook (the buyer, and every member of the club the
 * subscription pays for), joining a club, leaving it, and an admin removing or
 * blocking a member. A hand grant (`grant:zoom:<uid>` written with wrangler)
 * and a past-due grace that runs out have no request to hang this on; both
 * show on the next change. docs/PRO_LAUNCH_ANALYTICS.md.
 */

import { capturePostHogEvent } from './posthog.js';
import { resolveAccess, entitlementStore, clubKey, PLAN_PRO } from './entitlements.js';
import { memberClub, clubMemberKey, clubByCustomerKey, isLiveMember } from './club-admin.js';

const PRO_SOURCES = Object.freeze({ subscription: 'personal', club: 'club', grant: 'grant' });

// The test-account filter in PostHog drops these hosts (project 295629), so
// events sent from them are test data by the same rule the dashboards use.
const NON_PRODUCTION_HOST = /-dev\.|^localhost$|^127\.0\.0\.1$/;

/** The host analytics events from this Worker are filed under, from WEB_ORIGIN. */
export function analyticsHost(env) {
  try {
    return new URL(env?.WEB_ORIGIN).host || null;
  } catch {
    return null;
  }
}

/** Whether this Worker is production, by its WEB_ORIGIN (no origin: not production). */
export function isProductionAnalytics(env) {
  const host = analyticsHost(env);
  return Boolean(host) && !NON_PRODUCTION_HOST.test(host.split(':')[0]);
}

/**
 * The person properties for an access answer from `resolveAccess`.
 *
 * `plan` is the plan, not the gate: with ENTITLEMENT_ENFORCE "0" (dev) every
 * account is let through, but one that never paid is still `free`.
 *
 * @param {{plan?: string, source?: string, status?: string|null}} access
 * @returns {{plan: 'pro'|'free', pro_source: string|null, pro_status: string|null}}
 */
export function planProperties(access) {
  if (access?.plan !== PLAN_PRO) return { plan: 'free', pro_source: null, pro_status: null };
  return {
    plan: 'pro',
    pro_source: PRO_SOURCES[access.source] ?? access.source ?? null,
    pro_status: access.status ?? null,
  };
}

/** The `$set` body, with the environment's prefix. */
export function planPropertySet(env, access) {
  const props = planProperties(access);
  if (isProductionAnalytics(env)) return props;
  return Object.fromEntries(Object.entries(props).map(([key, value]) => [`dev_${key}`, value]));
}

/**
 * Work out one account's plan and send it to PostHog.
 *
 * Never throws. `membership` says which club to count: leave it out to look it
 * up (`club-of:zoom:<uid>`), pass null for "in no club" (the caller has just
 * removed them), or `{clubId, club}` for a club the caller has in hand, so a
 * record it has just written is not read back.
 *
 * @param {Object} env
 * @param {string} uid
 * @param {{membership?: {clubId: string, club: Object}|null, now?: number, fetchImpl?: typeof fetch}} [options]
 * @returns {Promise<Object|null>} what was set, or null when nothing was
 */
export async function syncPlanProperty(env, uid, { membership, now = Date.now(), fetchImpl } = {}) {
  if (!uid || typeof uid !== 'string' || !env?.POSTHOG_API_KEY) return null;
  try {
    const club = membership === undefined ? await memberClub(env, uid) : membership;
    const access = await resolveAccess(
      env,
      { uid, clubId: club?.clubId ?? null, club: club?.club ?? null },
      now
    );
    const $set = planPropertySet(env, access);
    await capturePostHogEvent(
      env,
      '$set',
      { distinct_id: `zoom:${uid}`, $set, $host: analyticsHost(env) },
      fetchImpl ? { fetchImpl } : {}
    );
    return $set;
  } catch (error) {
    console.error('Plan property sync failed:', error?.message || error);
    return null;
  }
}

/**
 * Sync every live member of the club a Stripe customer pays for, after the
 * club's plan fields moved. `projected` (what the webhook just wrote) is laid
 * over the stored record, so the answer does not depend on reading back a
 * write. Members are a handful (the buyer and up to three others).
 *
 * Never throws. Accounts in `skip` are left out (already synced).
 *
 * @returns {Promise<string[]>} the uids synced
 */
export async function syncClubPlanProperties(env, customerId, projected, { skip = [], now = Date.now(), fetchImpl } = {}) {
  if (!customerId || !env?.POSTHOG_API_KEY) return [];
  const store = entitlementStore(env);
  if (!store) return [];
  try {
    const clubId = await store.get(clubByCustomerKey(customerId));
    if (!clubId) return [];
    const stored = await store.get(clubKey(clubId), 'json');
    if (!stored) return [];
    const club = projected
      ? {
          ...stored,
          status: projected.status,
          currentPeriodEnd: projected.currentPeriodEnd,
          cancelAtPeriodEnd: Boolean(projected.cancelAtPeriodEnd),
        }
      : stored;

    const prefix = clubMemberKey(clubId, '');
    const uids = [];
    let cursor;
    do {
      // eslint-disable-next-line no-await-in-loop
      const listed = await store.list({ prefix, cursor });
      for (const entry of listed.keys ?? []) {
        const uid = entry.name.slice(prefix.length);
        if (!uid || skip.includes(uid)) continue;
        // eslint-disable-next-line no-await-in-loop
        const row = await store.get(entry.name, 'json').catch(() => null);
        if (isLiveMember(row)) uids.push(uid);
      }
      cursor = listed.list_complete === false ? listed.cursor : undefined;
    } while (cursor);

    await Promise.all(uids.map((uid) => syncPlanProperty(env, uid, { membership: { clubId, club }, now, fetchImpl })));
    return uids;
  } catch (error) {
    console.error('Club plan property sync failed:', error?.message || error);
    return [];
  }
}

/**
 * Hand a sync to `ctx.waitUntil` when there is one, so the response is not
 * held for PostHog; otherwise wait for it (tests, and callers without ctx).
 */
export async function afterResponse(ctx, promise) {
  if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(promise);
  else await promise;
}
