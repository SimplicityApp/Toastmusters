import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createClubFromPending } from './club-admin.js';
import { handleClub } from './club.js';
import { bearer, makeEnv } from './club-membership-helpers.js';

/**
 * Joining a club, leaving it, and being removed or blocked from it move an
 * account's Pro, so each one moves the `plan` person property in PostHog
 * (worker/plan-property.js, #245), without holding the response for it.
 */

const CODE = 'DTSP-7K2QM9';

let env;
let posthog;
let waited;

function call(path, { headers = {}, body } = {}) {
  const request = new Request(`https://zoom.timer.simple-tech.app${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '1.2.3.4', ...headers },
    body: JSON.stringify(body ?? {}),
  });
  return handleClub(request, new URL(request.url), env, { ctx: { waitUntil: (p) => waited.push(p) } });
}

const join = (uid) => call('/api/club/activate', { headers: bearer(uid), body: { code: CODE } });

/** What PostHog was told about each person's plan, once the deferred work ran. */
async function plans() {
  await Promise.all(waited);
  return Object.fromEntries(
    posthog.mock.calls
      .map(([, init]) => JSON.parse(init.body))
      .filter((b) => b.event === '$set')
      .map((b) => [b.properties.distinct_id, b.properties.$set])
  );
}

beforeEach(async () => {
  env = makeEnv({ POSTHOG_API_KEY: 'phc_test' });
  posthog = vi.fn(async () => new Response('{}'));
  vi.stubGlobal('fetch', posthog);
  waited = [];
  await createClubFromPending(env, { clubName: 'Downtown Speakers', uid: 'owner-uid' }, { code: 'DTSP7K2QM9' });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the plan person property follows club membership', () => {
  it('makes a joining account Pro through the club, after the response', async () => {
    const res = await join('ann');
    expect(res.status).toBe(200);
    expect(waited).toHaveLength(1);
    expect(await plans()).toEqual({ 'zoom:ann': { plan: 'pro', pro_source: 'club', pro_status: 'active' } });
  });

  it('makes an account that leaves free again', async () => {
    await join('ann');
    posthog.mockClear();
    waited = [];

    expect((await call('/api/club/leave', { headers: bearer('ann') })).status).toBe(200);
    expect(await plans()).toEqual({ 'zoom:ann': { plan: 'free', pro_source: null, pro_status: null } });
  });

  it('makes a removed or blocked member free', async () => {
    await join('ann');
    await join('bob');
    posthog.mockClear();
    waited = [];

    const owner = bearer('owner-uid');
    expect((await call('/api/club/members/ann/role', { headers: owner, body: { role: 'revoked' } })).status).toBe(200);
    expect((await call('/api/club/members/bob/block', { headers: owner, body: { blocked: true } })).status).toBe(200);

    expect(await plans()).toEqual({
      'zoom:ann': { plan: 'free', pro_source: null, pro_status: null },
      'zoom:bob': { plan: 'free', pro_source: null, pro_status: null },
    });
  });

  it('sends nothing when nothing changed: a refused code, or a role change', async () => {
    expect((await call('/api/club/activate', { headers: bearer('ann'), body: { code: 'NOPE-000000' } })).status).not.toBe(200);
    await join('bob');
    posthog.mockClear();
    waited = [];

    await call('/api/club/members/bob/role', { headers: bearer('owner-uid'), body: { role: 'editor' } });
    expect(await plans()).toEqual({});
  });

  it('joins all the same when PostHog is down', async () => {
    posthog.mockRejectedValue(new Error('posthog down'));
    const res = await join('ann');
    expect(res.status).toBe(200);
    await expect(Promise.all(waited)).resolves.toBeDefined();
  });
});
