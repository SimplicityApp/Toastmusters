import { describe, it, expect, vi } from 'vitest';
import {
  analyticsHost,
  isProductionAnalytics,
  planProperties,
  planPropertySet,
  syncClubPlanProperties,
  syncPlanProperty,
} from './plan-property.js';
import { entitlementKey, grantKey, clubKey } from './entitlements.js';
import { clubByCustomerKey, clubMemberKey, clubOfKey } from './club-admin.js';

const NOW = 1_800_000_000_000;
const PROD = 'https://www.timer.simple-tech.app';

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    store,
    get: async (key, type) => {
      const raw = store.get(key);
      if (raw === undefined) return null;
      return type === 'json' ? JSON.parse(raw) : raw;
    },
    put: async (key, value) => { store.set(key, value); },
    delete: async (key) => { store.delete(key); },
    list: async ({ prefix = '' } = {}) => ({
      keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
    }),
  };
}

const activeRecord = { plan: 'pro', status: 'active', currentPeriodEnd: NOW + 86_400_000 };
const activeClub = { name: 'Downtown Speakers', status: 'active', currentPeriodEnd: NOW + 86_400_000, stripeCustomerId: 'cus_1' };

const envWith = (seed = {}, over = {}) => ({
  PROFILES: makeKv(seed),
  POSTHOG_API_KEY: 'phc_test',
  WEB_ORIGIN: PROD,
  ENTITLEMENT_ENFORCE: '1',
  ...over,
});

const sets = (fetchImpl) =>
  fetchImpl.mock.calls.map(([, init]) => JSON.parse(init.body)).map((b) => ({ event: b.event, ...b.properties }));

describe('planProperties', () => {
  it('names who pays: personal, club or grant', () => {
    expect(planProperties({ plan: 'pro', source: 'subscription', status: 'active' })).toEqual({ plan: 'pro', pro_source: 'personal', pro_status: 'active' });
    expect(planProperties({ plan: 'pro', source: 'club', status: 'past_due' })).toEqual({ plan: 'pro', pro_source: 'club', pro_status: 'past_due' });
    expect(planProperties({ plan: 'pro', source: 'grant', status: 'granted' })).toEqual({ plan: 'pro', pro_source: 'grant', pro_status: 'granted' });
  });

  // Dev lets everyone through (ENTITLEMENT_ENFORCE "0") but nobody paid.
  it('is free for anyone without Pro, however the gate is set', () => {
    expect(planProperties({ plan: 'free', source: 'unenforced', entitled: true })).toEqual({ plan: 'free', pro_source: null, pro_status: null });
    expect(planProperties(null)).toEqual({ plan: 'free', pro_source: null, pro_status: null });
  });

  it('prefixes the properties off production, so a dev purchase never makes a real person Pro', () => {
    const access = { plan: 'pro', source: 'subscription', status: 'active' };
    expect(planPropertySet({ WEB_ORIGIN: PROD }, access)).toEqual({ plan: 'pro', pro_source: 'personal', pro_status: 'active' });
    expect(planPropertySet({ WEB_ORIGIN: 'https://www.timer-dev.simple-tech.app' }, access)).toEqual({
      dev_plan: 'pro',
      dev_pro_source: 'personal',
      dev_pro_status: 'active',
    });
    expect(isProductionAnalytics({ WEB_ORIGIN: 'http://localhost:8787' })).toBe(false);
    expect(isProductionAnalytics({})).toBe(false);
    expect(analyticsHost({ WEB_ORIGIN: PROD })).toBe('www.timer.simple-tech.app');
  });
});

describe('syncPlanProperty', () => {
  it('sets plan and pro_source on zoom:<uid> from their own subscription', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    const env = envWith({ [entitlementKey('u1')]: activeRecord });
    expect(await syncPlanProperty(env, 'u1', { now: NOW, fetchImpl })).toEqual({ plan: 'pro', pro_source: 'personal', pro_status: 'active' });
    expect(sets(fetchImpl)).toEqual([
      {
        event: '$set',
        distinct_id: 'zoom:u1',
        $set: { plan: 'pro', pro_source: 'personal', pro_status: 'active' },
        $host: 'www.timer.simple-tech.app',
        $geoip_disable: true,
      },
    ]);
  });

  it('finds the club an account is in when the caller does not say', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    const env = envWith({
      [clubOfKey('u2')]: { clubId: 'club-1' },
      [clubKey('club-1')]: activeClub,
      [clubMemberKey('club-1', 'u2')]: { role: 'member' },
    });
    expect(await syncPlanProperty(env, 'u2', { now: NOW, fetchImpl })).toMatchObject({ plan: 'pro', pro_source: 'club' });
  });

  it('counts a member who was just removed as in no club', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    // The index is still there: the caller knows better than a read-back.
    const env = envWith({ [clubOfKey('u2')]: { clubId: 'club-1' }, [clubKey('club-1')]: activeClub, [clubMemberKey('club-1', 'u2')]: { role: 'member' } });
    expect(await syncPlanProperty(env, 'u2', { membership: null, now: NOW, fetchImpl })).toEqual({ plan: 'free', pro_source: null, pro_status: null });
  });

  it('reports a comp as a grant', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    const env = envWith({ [grantKey('u3')]: { reason: 'owner' } });
    expect(await syncPlanProperty(env, 'u3', { membership: null, now: NOW, fetchImpl })).toMatchObject({ plan: 'pro', pro_source: 'grant' });
  });

  it('never throws, and sends nothing without a key or a uid', async () => {
    const down = vi.fn(async () => { throw new Error('posthog down'); });
    await expect(syncPlanProperty(envWith(), 'u1', { now: NOW, fetchImpl: down })).resolves.toMatchObject({ plan: 'free' });

    const brokenStore = { get: async () => { throw new Error('kv down'); } };
    await expect(syncPlanProperty({ ...envWith(), PROFILES: brokenStore }, 'u1', { fetchImpl: down })).resolves.toMatchObject({ plan: 'free' });

    const fetchImpl = vi.fn();
    expect(await syncPlanProperty({ ...envWith(), POSTHOG_API_KEY: '' }, 'u1', { fetchImpl })).toBeNull();
    expect(await syncPlanProperty(envWith(), null, { fetchImpl })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('syncClubPlanProperties', () => {
  const clubSeed = {
    [clubByCustomerKey('cus_1')]: 'club-1',
    [clubKey('club-1')]: activeClub,
    [clubMemberKey('club-1', 'buyer')]: { role: 'admin' },
    [clubMemberKey('club-1', 'u2')]: { role: 'member' },
    [clubMemberKey('club-1', 'u3')]: { role: 'editor' },
    [clubMemberKey('club-1', 'gone')]: { blockedAt: 1 },
  };

  // The club lapsed: everyone it carried is free now, not at their next visit.
  it('moves every live member with the club, using the status just written', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    const env = envWith(clubSeed);
    const lapsed = { status: 'canceled', currentPeriodEnd: NOW - 1, cancelAtPeriodEnd: true };

    const synced = await syncClubPlanProperties(env, 'cus_1', lapsed, { skip: ['buyer'], now: NOW, fetchImpl });

    expect(synced.sort()).toEqual(['u2', 'u3']);
    expect(sets(fetchImpl).map((s) => [s.distinct_id, s.$set.plan])).toEqual(
      expect.arrayContaining([['zoom:u2', 'free'], ['zoom:u3', 'free']])
    );
  });

  it('gives club members the club as their source while it is paid for', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}'));
    await syncClubPlanProperties(envWith(clubSeed), 'cus_1', { status: 'active', currentPeriodEnd: NOW + 1 }, { skip: ['buyer'], now: NOW, fetchImpl });
    expect(sets(fetchImpl).every((s) => s.$set.pro_source === 'club')).toBe(true);
  });

  it('does nothing for a customer with no club, and never throws', async () => {
    const fetchImpl = vi.fn();
    expect(await syncClubPlanProperties(envWith(), 'cus_1', null, { fetchImpl })).toEqual([]);
    expect(await syncClubPlanProperties(envWith({}, { PROFILES: { get: async () => { throw new Error('kv down'); } } }), 'cus_1', null, { fetchImpl })).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
