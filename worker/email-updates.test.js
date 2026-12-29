import { describe, it, expect, vi, afterEach } from 'vitest';
import { handleEmailUpdates, optInKey, readEmailUpdates } from './email-updates.js';
import { recordOptOut } from './unsubscribe.js';
import { mintSessionToken } from './session-token.js';
import { EMAIL_UPDATES_WORDING, EMAIL_UPDATES_WORDINGS } from '../packages/shared/emailUpdates.js';

const SIGNING_KEY = 'test-session-signing-key';
const NOW = 1_800_000_000_000;
const UID = 'zoom-user-1';
const CONTACT = `contact:zoom:${UID}`;
const OPT_IN = `optin:zoom:${UID}`;
const OPT_OUT = `optout:zoom:${UID}`;
const contact = { email: 'sarah@example.com', firstName: 'Sarah', lastName: 'Smith', updatedAt: 1 };
const YES = { on: true, wording: EMAIL_UPDATES_WORDING };

function makeEnv(seed = {}, over = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    store,
    stored: (key) => (store.has(key) ? JSON.parse(store.get(key)) : null),
    SESSION_SIGNING_KEY: SIGNING_KEY,
    ANNOUNCE_POSTAL_ADDRESS: '1 Main St, Townsville',
    PROFILES: {
      get: vi.fn(async (key, type) => {
        const raw = store.get(key) ?? null;
        return raw !== null && type === 'json' ? JSON.parse(raw) : raw;
      }),
      put: vi.fn(async (key, value) => { store.set(key, value); }),
      delete: vi.fn(async (key) => { store.delete(key); }),
    },
    ...over,
  };
}

const post = (body, { token = mintSessionToken(UID, SIGNING_KEY), method = 'POST' } = {}) =>
  new Request('https://zoom.example.com/api/zoom/email-updates', {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });

const status = async (env) => (await readEmailUpdates(env, UID))?.status ?? null;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('what the app may offer', () => {
  it('says on for someone with an address on file who has not answered, and stores that default yes once', async () => {
    const env = makeEnv({ [CONTACT]: contact });
    expect(await readEmailUpdates(env, UID)).toEqual({ status: 'on', postalAddress: '1 Main St, Townsville' });
    expect(env.stored(OPT_IN)).toMatchObject({ wording: EMAIL_UPDATES_WORDING, default: true });
    const { optedInAt } = env.stored(OPT_IN);
    await readEmailUpdates(env, UID);
    expect(env.stored(OPT_IN).optedInAt).toBe(optedInAt);
    expect(env.PROFILES.put).toHaveBeenCalledTimes(1);
  });

  it('never turns the default on for someone who opted out, and keeps their own yes as it was', async () => {
    const off = makeEnv({ [CONTACT]: contact, [OPT_OUT]: { optedOutAt: 2 } });
    expect(await status(off)).toBe('off');
    expect(off.stored(OPT_IN)).toBeNull();
    const own = makeEnv({ [CONTACT]: contact, [OPT_IN]: { optedInAt: 1, wording: '2026-12' } });
    await readEmailUpdates(own, UID);
    expect(own.stored(OPT_IN)).toEqual({ optedInAt: 1, wording: '2026-12' });
  });

  it('still answers on when the default yes cannot be stored', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = makeEnv({ [CONTACT]: contact });
    env.PROFILES.put = async () => { throw new Error('kv down'); };
    expect(await status(env)).toBe('on');
  });

  it('says on after a yes, and off after an opt-out, whichever way it came', async () => {
    expect(await status(makeEnv({ [CONTACT]: contact, [OPT_IN]: { optedInAt: 1 } }))).toBe('on');
    expect(await status(makeEnv({ [CONTACT]: contact, [OPT_IN]: { optedInAt: 1 }, [OPT_OUT]: { optedOutAt: 2 } }))).toBe('off');
    expect(await status(makeEnv({ [CONTACT]: contact, [OPT_OUT]: { optedOutAt: 2 } }))).toBe('off');
  });

  it.each([
    ['there is no contact', {}],
    ['the contact has no usable address', { [CONTACT]: { ...contact, email: null } }],
    ['Resend reported a complaint', { [CONTACT]: contact, [OPT_OUT]: { optedOutAt: 2, reason: 'complained' } }],
  ])('offers nothing when %s', async (_label, seed) => {
    expect(await readEmailUpdates(makeEnv(seed), UID)).toBeNull();
  });

  it('shows an off switch only with the mailing address, and always lets a yes be taken back', async () => {
    const unset = { ANNOUNCE_POSTAL_ADDRESS: ' ' };
    const yes = { [CONTACT]: contact, [OPT_IN]: { optedInAt: 1 } };
    expect(await readEmailUpdates(makeEnv({ [CONTACT]: contact, [OPT_OUT]: { optedOutAt: 2 } }, unset), UID)).toBeNull();
    expect(await readEmailUpdates(makeEnv({ [CONTACT]: contact }, unset), UID)).toEqual({ status: 'on', postalAddress: null });
    expect(await readEmailUpdates(makeEnv(yes, unset), UID)).toEqual({ status: 'on', postalAddress: null });
    const env = makeEnv(yes, unset);
    await handleEmailUpdates(post({ on: false }), env, { now: NOW });
    expect(env.stored(OPT_OUT)).toEqual({ optedOutAt: NOW });
  });

  it('offers nothing when the store is missing or down', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await readEmailUpdates({ ANNOUNCE_POSTAL_ADDRESS: 'x' }, UID)).toBeNull();
    const env = makeEnv({ [CONTACT]: contact });
    env.PROFILES.get = async () => { throw new Error('kv down'); };
    expect(await readEmailUpdates(env, UID)).toBeNull();
  });
});

describe('POST /api/zoom/email-updates', () => {
  it('keeps a yes with its date and the words it answered, and nothing else', async () => {
    const env = makeEnv({ [CONTACT]: contact });
    const res = await handleEmailUpdates(post(YES), env, { now: NOW });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'on' });
    expect(env.stored(OPT_IN)).toEqual({ optedInAt: NOW, wording: EMAIL_UPDATES_WORDING });
    expect(await status(env)).toBe('on');
  });

  it('a no is the opt-out every send honours, before or after a yes', async () => {
    for (const seed of [{ [CONTACT]: contact }, { [CONTACT]: contact, [OPT_IN]: { optedInAt: 1, wording: EMAIL_UPDATES_WORDING } }]) {
      const env = makeEnv(seed);
      const res = await handleEmailUpdates(post({ on: false }), env, { now: NOW });
      expect(await res.json()).toEqual({ status: 'off' });
      expect(env.stored(OPT_OUT)).toEqual({ optedOutAt: NOW });
      expect(await status(env)).toBe('off');
    }
  });

  it('a new yes after an unsubscribe counts again, with the new date', async () => {
    const env = makeEnv({ [CONTACT]: contact, [OPT_IN]: { optedInAt: 1, wording: EMAIL_UPDATES_WORDING } });
    await recordOptOut(env.PROFILES, UID, 2);
    await handleEmailUpdates(post(YES), env, { now: NOW });
    expect(env.stored(OPT_OUT)).toBeNull();
    expect(env.stored(OPT_IN).optedInAt).toBe(NOW);
  });

  it.each([
    ['Resend reported the address', { [CONTACT]: contact, [OPT_OUT]: { optedOutAt: 2, reason: 'bounced' } }],
    ['there is no address to write to', {}],
  ])('refuses a yes and records nothing when %s', async (_label, seed) => {
    const env = makeEnv(seed);
    const res = await handleEmailUpdates(post(YES), env, { now: NOW });
    expect(res.status).toBe(409);
    expect(env.PROFILES.put).not.toHaveBeenCalled();
    expect(env.PROFILES.delete).not.toHaveBeenCalled();
  });

  it('never clears a spam report, whether the person said no here before it or after', async () => {
    for (const order of [['complained', null], [null, 'complained']]) {
      const env = makeEnv({ [CONTACT]: contact, [OPT_IN]: { optedInAt: 1, wording: EMAIL_UPDATES_WORDING } });
      for (const reason of order) {
        if (reason) await recordOptOut(env.PROFILES, UID, 2, reason);
        else await handleEmailUpdates(post({ on: false }), env, { now: NOW });
      }
      expect(await status(env)).toBeNull();
      expect((await handleEmailUpdates(post(YES), env, { now: NOW })).status).toBe(409);
      expect(env.stored(OPT_OUT)).toMatchObject({ reason: 'complained' });
    }
  });

  it('someone whose yes is only half saved stays opted out', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = makeEnv({ [CONTACT]: contact, [OPT_OUT]: { optedOutAt: 2 } });
    env.PROFILES.delete = async () => { throw new Error('kv down'); };
    expect((await handleEmailUpdates(post(YES), env, { now: NOW })).status).toBe(503);
    expect(await status(env)).toBe('off');
  });

  it.each([
    ['nothing', {}],
    ['a truthy value that is not true', { on: 'true', wording: EMAIL_UPDATES_WORDING }],
    ['a yes without the words', { on: true }],
    ['a yes to words we never showed', { on: true, wording: 'constructor' }],
    ['something that is not JSON', 'on=true'],
    ['a body far too long', { ...YES, padding: 'x'.repeat(2000) }],
  ])('refuses %s', async (_label, body) => {
    const env = makeEnv({ [CONTACT]: contact });
    expect((await handleEmailUpdates(post(body), env)).status).toBe(400);
    expect(env.PROFILES.put).not.toHaveBeenCalled();
  });

  it('takes the user from the signed session only', async () => {
    const env = makeEnv({ [CONTACT]: contact });
    expect((await handleEmailUpdates(post(YES, { token: null }), env)).status).toBe(401);
    expect((await handleEmailUpdates(post(YES, { token: 'forged' }), env)).status).toBe(401);
    expect((await handleEmailUpdates(post(null, { method: 'GET' }), env)).status).toBe(405);
    await handleEmailUpdates(post({ ...YES, uid: 'someone-else' }), env, { now: NOW });
    expect([...env.store.keys()].filter((key) => key.startsWith('optin:'))).toEqual([optInKey(UID)]);
  });
});

describe('the words', () => {
  it('say what the emails are for and that a yes can be taken back', () => {
    const words = EMAIL_UPDATES_WORDINGS[EMAIL_UPDATES_WORDING];
    expect(words.body).toMatch(/new features, offers and important changes/);
    expect(words.body).toMatch(/address on your Zoom account/);
    expect(words.withdraw).toMatch(/stop any time/);
  });
});
