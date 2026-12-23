import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeKv } from './durable-object-fake.js';
import { handleResendWebhook, signResendPayload } from './resend-webhook.js';

const SECRET = `whsec_${btoa('a signing key of some length')}`;
const NOW = Date.parse('2027-01-10T12:00:00Z');
const NOW_SEC = NOW / 1000;
const URL_ = 'https://www.toastmusters.com/api/resend/webhook';

const event = (type, data = {}) => ({
  type,
  created_at: '2027-01-10T11:59:58.000Z',
  data: { email_id: 'e1', to: ['one@example.com'], subject: 'News', tags: { campaign: 'launch', uid: 'u1' }, ...data },
});
const bounce = (type, data) => event('email.bounced', { bounce: { type, subType: 'General', message: 'no' }, ...data });

let env;
let captured;
const fetchImpl = async (_url, init) => {
  captured.push(JSON.parse(init.body));
  return new Response('{}');
};

function deliver(payload, { headers, method = 'POST', ...sign } = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const signed = headers ?? signResendPayload(body, SECRET, { timestamp: NOW_SEC, ...sign });
  return handleResendWebhook(new Request(URL_, { method, headers: signed, ...(method === 'POST' ? { body } : {}) }), env, { now: NOW, fetchImpl });
}
const optOut = (uid = 'u1') => env.PROFILES.get(`optout:zoom:${uid}`, 'json');

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  captured = [];
  env = { PROFILES: makeKv({ 'contact:zoom:u1': { email: 'one@example.com' } }), RESEND_WEBHOOK_SECRET: SECRET, POSTHOG_API_KEY: 'phc_test' };
});
afterEach(() => vi.restoreAllMocks());

describe('what stops the mail', () => {
  it.each([
    ['a spam report', event('email.complained'), 'complained', 'email_complained'],
    ['a dead address', bounce('Permanent'), 'bounced', 'email_bounced'],
    ['an address Resend already refuses', event('email.suppressed'), 'suppressed', 'email_suppressed'],
  ])('%s becomes an opt-out with its reason', async (_what, payload, reason, name) => {
    expect((await deliver(payload)).status).toBe(200);
    expect(await optOut()).toEqual({ optedOutAt: NOW, reason });
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ event: name, properties: { distinct_id: 'zoom:u1', campaign: 'launch', lasting: true, $host: 'www.toastmusters.com' } });
    // The policy: analytics count these emails without the address.
    expect(JSON.stringify(captured)).not.toContain('@');
  });

  it('a full mailbox does not', async () => {
    await deliver(bounce('Transient'));
    expect(await optOut()).toBeNull();
    expect(captured[0]).toMatchObject({ event: 'email_bounced', properties: { lasting: false } });
  });

  it('a bounce of an address the person has since changed does not; a complaint always does', async () => {
    env.PROFILES = makeKv({ 'contact:zoom:u1': { email: 'New@example.com' } });
    await deliver(bounce('Permanent'));
    expect(await optOut()).toBeNull();
    await deliver(bounce('Permanent', { to: ['new@example.com'] }));
    expect(await optOut()).toMatchObject({ reason: 'bounced' });

    env.PROFILES = makeKv({ 'contact:zoom:u1': { email: 'new@example.com' } });
    await deliver(event('email.complained'));
    expect(await optOut()).toMatchObject({ reason: 'complained' });
  });

  it('keeps the first opt-out when a delivery comes again, and PostHog can tell it is the same one', async () => {
    env.PROFILES = makeKv({ 'contact:zoom:u1': { email: 'one@example.com' }, 'optout:zoom:u1': { optedOutAt: 5 } });
    await deliver(event('email.complained'), { id: 'msg_a' });
    await deliver(event('email.complained'), { id: 'msg_a' });
    await deliver(event('email.complained'), { id: 'msg_b' });
    // Their own unsubscribe keeps its date; the report is added, so a later yes can't clear it.
    expect(await optOut()).toEqual({ optedOutAt: 5, reason: 'complained', own: true });
    expect(captured[0].uuid).toBe(captured[1].uuid);
    expect(captured[2].uuid).not.toBe(captured[0].uuid);
  });
});

describe('what it leaves alone', () => {
  it.each([
    ['the club admin link', event('email.complained', { tags: { category: 'club_admin_link' } })],
    ['mail with no tags', event('email.complained', { tags: undefined })],
    ['a uid that is not one', event('email.complained', { tags: { campaign: 'launch', uid: 'a/b' } })],
    ['other events', event('email.delivered')],
    ['a name every object has', event('constructor')],
    ['someone who removed the app', event('email.complained', { tags: { campaign: 'launch', uid: 'gone' } })],
  ])('%s: answered, nothing written or counted', async (_what, payload) => {
    expect((await deliver(payload)).status).toBe(200);
    expect(env.PROFILES.puts).toEqual([]);
    expect(captured).toEqual([]);
  });
});

describe('who may call it', () => {
  const payload = event('email.complained');
  const body = JSON.stringify(payload);
  const good = () => signResendPayload(body, SECRET, { timestamp: NOW_SEC });

  it.each([
    ['no signature', () => ({})],
    ['another secret', () => signResendPayload(body, `whsec_${btoa('another key')}`, { timestamp: NOW_SEC })],
    ['another body', () => signResendPayload(`${body} `, SECRET, { timestamp: NOW_SEC })],
    ['another delivery id', () => ({ ...good(), 'svix-id': 'msg_2' })],
    ['an old delivery', () => signResendPayload(body, SECRET, { timestamp: NOW_SEC - 301 })],
    ['one from the future', () => signResendPayload(body, SECRET, { timestamp: NOW_SEC + 301 })],
    ['no real time', () => signResendPayload(body, SECRET, { timestamp: 'soon' })],
    ['an unknown scheme', () => ({ ...good(), 'svix-signature': good()['svix-signature'].replace('v1,', 'v1a,') })],
    ['an empty signature', () => ({ ...good(), 'svix-signature': 'v1,' })],
  ])('refuses %s', async (_what, headers) => {
    expect((await deliver(payload, { headers: headers() })).status).toBe(400);
    expect(env.PROFILES.puts).toEqual([]);
  });

  it('takes any of several signatures, for a secret being changed', async () => {
    const other = signResendPayload(body, `whsec_${btoa('another key')}`, { timestamp: NOW_SEC })['svix-signature'];
    expect((await deliver(payload, { headers: { ...good(), 'svix-signature': `${other} ${good()['svix-signature']}` } })).status).toBe(200);
  });

  it('takes the signature of the published Svix example', async () => {
    // https://docs.svix.com/receiving/verifying-payloads/how-manual
    const { verifyResendSignature } = await import('./resend-webhook.js');
    const headers = new Headers({
      'svix-id': 'msg_p5jXN8AQM9LWM0D4loKWxJek',
      'svix-timestamp': '1614265330',
      'svix-signature': 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
    });
    expect(verifyResendSignature('{"test": 2432232314}', headers, 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw', 1614265330)).toBe(true);
  });

  it('says when it is not set up, and takes POST only', async () => {
    expect((await deliver('', { method: 'GET' })).status).toBe(405);
    delete env.RESEND_WEBHOOK_SECRET;
    expect((await deliver(payload, { headers: good() })).status).toBe(503);
  });

  it('asks for the delivery again when the opt-out could not be written', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    env.PROFILES.put = async () => {
      throw new Error('KV is down');
    };
    expect((await deliver(payload)).status).toBe(500);
    expect(captured).toEqual([]);
  });

  it('answers a signed body that is not JSON', async () => {
    expect((await deliver('nonsense')).status).toBe(400);
  });
});
