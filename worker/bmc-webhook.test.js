import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleBmcWebhook, signBmcPayload, verifyBmcSignature } from './bmc-webhook.js';
import { makeKv } from './durable-object-fake.js';

const SECRET = 'bmc-signing-secret';
const NOW = Date.parse('2027-01-10T12:00:00Z');
const URL_ = 'https://www.toastmusters.com/api/webhooks/buymeacoffee';

// The sample of the published spec (1.0.0), field for field:
// https://cdn.buymeacoffee.com/assets/integrations/bmc-webhooks-openapi.json
const DONATION = {
  id: 98765,
  object: 'payment',
  transaction_id: 'pi_3QxxxxxYyyyyy',
  status: 'succeeded',
  refunded: 'false',
  amount: 15.0,
  coffee_count: 3,
  coffee_price: 5.0,
  currency: 'USD',
  total_amount_charged: 15.0,
  application_fee: 0.75,
  supporter_name: 'Alex',
  supporter_name_type: 'default',
  supporter_id: 42,
  supporter_email: 'alex@example.com',
  support_note: 'Keep up the great work!',
  note_hidden: 'false',
  support_type: 'Supporter',
  message: 'Alex bought 3 coffees',
  created_at: 1719825600,
  refunded_at: null,
};
const SUBSCRIPTION = {
  id: 12,
  psp_id: 'sub_1',
  duration_type: 'month',
  status: 'active',
  amount: 5,
  currency: 'USD',
  supporter_name: 'Alex',
  supporter_id: 42,
  supporter_email: 'alex@example.com',
  support_note: 'Keep up the great work!',
  started_at: 1719825600,
  canceled_at: null,
};
const event = (type, data = DONATION, envelope = {}) => ({ event_id: 1234, type, live_mode: true, created: 1719825601, attempt: 1, data, ...envelope });
const created = (envelope) => event('donation.created', DONATION, envelope);
const refunded = () => event('donation.refunded', { ...DONATION, status: 'refunded', refunded: 'true', refunded_at: 1719912000 }, { event_id: 1300 });

let env;
let captured;
let logged;
let fetchImpl;

function deliver(payload, { signature, method = 'POST' } = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const headers = signature === null ? {} : { 'x-signature-sha256': signature ?? signBmcPayload(body, SECRET) };
  return handleBmcWebhook(new Request(URL_, { method, headers, ...(method === 'POST' ? { body } : {}) }), env, { now: NOW, fetchImpl });
}
const record = (key = 'bmc:donation:98765') => env.PROFILES.get(key, 'json');

beforeEach(() => {
  logged = ['log', 'warn', 'error'].map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
  captured = [];
  fetchImpl = vi.fn(async (_url, init) => {
    captured.push(JSON.parse(init.body));
    return new Response('{}');
  });
  env = { PROFILES: makeKv(), BMC_WEBHOOK_SECRET: SECRET, POSTHOG_API_KEY: 'phc_test', WEB_ORIGIN: 'https://www.toastmusters.com' };
});
afterEach(() => vi.restoreAllMocks());

describe('a donation', () => {
  it('is recorded and counted, with its amount, currency and coffees', async () => {
    expect((await deliver(created())).status).toBe(200);
    expect(await record()).toEqual({
      id: 98765,
      currency: 'USD',
      coffee_count: 3,
      events: {
        'donation.created': { eventId: 1234, at: '2024-07-01T09:20:00.000Z', receivedAt: '2027-01-10T12:00:00.000Z', amount: 15, counted: true },
      },
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ event: 'patron_donation_completed', timestamp: '2024-07-01T09:20:00.000Z' });
    expect(captured[0].properties).toEqual({
      distinct_id: 'bmc:donation:98765',
      $process_person_profile: false,
      $geoip_disable: true,
      $host: 'www.toastmusters.com',
      provider: 'buymeacoffee',
      amount: 15,
      currency: 'USD',
      coffee_count: 3,
      live_mode: true,
      source: 'webhook',
    });
  });

  it('that is refunded keeps both facts on one record', async () => {
    await deliver(created());
    await deliver(refunded());
    expect((await record()).events).toMatchObject({
      'donation.created': { counted: true },
      'donation.refunded': { at: '2024-07-02T09:20:00.000Z', amount: 15, counted: true },
    });
    expect(captured.map((sent) => sent.event)).toEqual(['patron_donation_completed', 'patron_donation_refunded']);
    expect(captured[0].uuid).not.toBe(captured[1].uuid);
  });

  it('whose refund arrives first ends up the same', async () => {
    await deliver(refunded());
    await deliver(created());
    expect(Object.keys((await record()).events).sort()).toEqual(['donation.created', 'donation.refunded']);
    expect(captured).toHaveLength(2);
  });

  it('shows what the monthly check needs in a key listing', async () => {
    await deliver(created());
    await deliver(refunded());
    const { keys } = await env.PROFILES.list({ prefix: 'bmc:' });
    expect(keys).toEqual([
      { name: 'bmc:donation:98765', metadata: { amount: 15, currency: 'USD', events: ['donation.created', 'donation.refunded'], counted: true } },
    ]);
  });
});

describe('monthly support and memberships', () => {
  it.each([
    ['recurring_donation.started', 'patron_recurring_started', 'bmc:recurring_donation:12', '2024-07-01T09:20:00.000Z'],
    ['recurring_donation.cancelled', 'patron_recurring_cancelled', 'bmc:recurring_donation:12', '2024-07-02T09:20:00.000Z'],
    ['membership.started', 'patron_membership_started', 'bmc:membership:12', '2024-07-01T09:20:00.000Z'],
    ['membership.cancelled', 'patron_membership_cancelled', 'bmc:membership:12', '2024-07-02T09:20:00.000Z'],
  ])('%s is %s', async (type, name, key, at) => {
    await deliver(event(type, { ...SUBSCRIPTION, canceled_at: 1719912000 }));
    expect(captured[0]).toMatchObject({ event: name, timestamp: at, properties: { distinct_id: key, amount: 5, currency: 'USD', interval: 'month' } });
    expect((await record(key)).events[type]).toMatchObject({ at, counted: true });
  });
});

describe('the supporter', () => {
  it.each([
    ['a donation', created()],
    ['a refund', refunded()],
    ['a membership', event('membership.started', SUBSCRIPTION)],
    ['text where a code should be', event('donation.created', { ...DONATION, currency: 'alex@example.com', amount: 'Alex', coffee_count: 'Alex' })],
  ])('of %s is not stored, sent on or logged', async (_what, payload) => {
    await deliver(payload);
    expect(captured).toHaveLength(1);
    const everything = JSON.stringify([captured, env.PROFILES.puts, logged.map((spy) => spy.mock.calls)]);
    for (const secret of ['Alex', 'alex@', 'great work', 'supporter', 'pi_3Q', 'sub_1']) expect(everything).not.toContain(secret);
  });
});

describe('the same thing twice', () => {
  it('counts once, even when a retry comes with an event id of its own', async () => {
    await deliver(created());
    const again = await deliver(created({ event_id: 1235, attempt: 2 }));
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ duplicate: true });
    expect(captured).toHaveLength(1);
    expect(env.PROFILES.puts).toHaveLength(1);
  });

  it('asks for a retry when the record could not be written, and PostHog can tell it is the same one', async () => {
    const { put } = env.PROFILES;
    env.PROFILES.put = async () => {
      throw new Error('KV is down');
    };
    expect((await deliver(created())).status).toBe(500);
    env.PROFILES.put = put;
    expect((await deliver(created({ event_id: 1235, attempt: 2, created: 1719826500 }))).status).toBe(200);
    expect(captured).toHaveLength(2);
    expect(captured[1]).toEqual(captured[0]);
  });

  it('asks for a retry when the record could not be read', async () => {
    env.PROFILES.get = async () => {
      throw new Error('KV is down');
    };
    expect((await deliver(created())).status).toBe(500);
    expect(captured).toEqual([]);
  });
});

describe('when PostHog fails', () => {
  it.each([
    ['is down', async () => { throw new Error('network down'); }],
    ['refuses it', async () => new Response('no', { status: 503 })],
  ])('and %s, the donation is still recorded, marked as not counted', async (_what, failing) => {
    fetchImpl = failing;
    expect((await deliver(created())).status).toBe(200);
    expect((await record()).events['donation.created'].counted).toBe(false);
    expect((await env.PROFILES.list({ prefix: 'bmc:' })).keys[0].metadata.counted).toBe(false);
  });

  it('a later delivery of the same donation counts it', async () => {
    const working = fetchImpl;
    fetchImpl = async () => new Response('no', { status: 503 });
    await deliver(created());
    fetchImpl = working;
    await deliver(created());
    expect(captured).toHaveLength(1);
    expect((await record()).events['donation.created'].counted).toBe(true);
  });

  it('gives PostHog a time limit, inside the 15 seconds we have', async () => {
    await deliver(created());
    expect(fetchImpl.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });
});

describe('what it leaves alone', () => {
  it.each([
    ['a dashboard test', created({ live_mode: false, event_id: 1 })],
    ['a changed membership', event('membership.updated', SUBSCRIPTION)],
    ['a shop order', event('extra_purchase.created')],
    ['a type it has never seen', event('something.new')],
    ['a name every object has', event('constructor')],
    ['no event at all', 'null'],
  ])('%s: answered, nothing written or counted', async (_what, payload) => {
    expect((await deliver(payload)).status).toBe(200);
    expect(env.PROFILES.puts).toEqual([]);
    expect(captured).toEqual([]);
  });
});

describe('who may call it', () => {
  const body = JSON.stringify(created());

  it.each([
    ['no signature', null],
    ['an empty signature', ''],
    ['another secret', signBmcPayload(body, 'another secret')],
    ['another body', signBmcPayload(`${body} `, SECRET)],
    ['half a signature', signBmcPayload(body, SECRET).slice(0, 32)],
    ['something that is not hex', 'z'.repeat(64)],
  ])('refuses %s', async (_what, signature) => {
    expect((await deliver(body, { signature })).status).toBe(401);
    expect(env.PROFILES.puts).toEqual([]);
    expect(captured).toEqual([]);
  });

  it('checks the signature the way the published example computes it', () => {
    // printf %s '{"test":1}' | openssl dgst -sha256 -hmac key
    expect(verifyBmcSignature('{"test":1}', 'd9a307313d7193daea61c047bfd9510ba39e4f41220b879e39f705cdc0e4a483', 'key')).toBe(true);
  });

  it.each([
    ['is not JSON', 'nonsense'],
    ['has no payment id', event('donation.created', { ...DONATION, id: undefined })],
    ['has no data', event('donation.created', null)],
    ['does not say whether it is live', created({ live_mode: undefined })],
  ])('fails a signed body that %s, so it shows in their dashboard', async (_what, payload) => {
    expect((await deliver(payload)).status).toBe(400);
    expect(env.PROFILES.puts).toEqual([]);
  });

  it('says when it is not set up, and takes POST only', async () => {
    expect((await deliver('', { method: 'GET' })).status).toBe(405);
    delete env.BMC_WEBHOOK_SECRET;
    expect((await deliver(created())).status).toBe(503);
  });
});
