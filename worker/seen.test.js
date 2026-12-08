import { describe, it, expect, vi } from 'vitest';
import { handleFirstOpen, markSeen, seenKey } from './seen.js';
import { mintSessionToken } from './session-token.js';

const kv = (entries = []) => {
  const store = new Map(entries);
  return { store, get: vi.fn(async (k) => (store.has(k) ? store.get(k) : null)), put: vi.fn(async (k, v) => void store.set(k, v)) };
};

describe('markSeen', () => {
  it('answers true once, recording when the account was first seen', async () => {
    const PROFILES = kv();
    expect(await markSeen({ PROFILES }, 'u1', undefined, 1234)).toBe(true);
    expect(JSON.parse(PROFILES.store.get(seenKey('u1')))).toEqual({ firstSeen: 1234 });
    expect(await markSeen({ PROFILES }, 'u1', undefined, 9999)).toBe(false);
    // Never rewritten.
    expect(PROFILES.put).toHaveBeenCalledTimes(1);
  });

  it('hands the write to waitUntil, so the session does not wait for it', async () => {
    const PROFILES = kv();
    const waitUntil = vi.fn();
    expect(await markSeen({ PROFILES }, 'u1', { waitUntil })).toBe(true);
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await waitUntil.mock.calls[0][0];
    expect(PROFILES.store.has(seenKey('u1'))).toBe(true);
  });

  it('fails closed: no store, no uid, or a read error answers false and writes nothing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await markSeen({}, 'u1')).toBe(false);
      expect(await markSeen({ PROFILES: kv() }, '')).toBe(false);
      const PROFILES = { get: vi.fn(async () => { throw new Error('kv down'); }), put: vi.fn() };
      expect(await markSeen({ PROFILES }, 'u1')).toBe(false);
      expect(PROFILES.put).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it('still answers true when the write fails, and says so in the log', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const PROFILES = { get: vi.fn(async () => null), put: vi.fn(async () => { throw new Error('kv down'); }) };
      expect(await markSeen({ PROFILES }, 'u1')).toBe(true);
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});

describe('POST /api/zoom/first-open', () => {
  const KEY = 'test-signing-key';
  const post = (token, method = 'POST') =>
    new Request('https://zoom.timer.simple-tech.app/api/zoom/first-open', {
      method,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

  it("says whether the session's account is new, once, from the signed uid only", async () => {
    const PROFILES = kv();
    const env = { PROFILES, SESSION_SIGNING_KEY: KEY };
    const token = mintSessionToken('u1', KEY);
    const first = await handleFirstOpen(post(token), env);
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    expect(await first.json()).toEqual({ newAccount: true });
    expect(PROFILES.store.has(seenKey('u1'))).toBe(true);
    expect(await (await handleFirstOpen(post(token), env)).json()).toEqual({ newAccount: false });
  });

  it('refuses a request with no session, or a session signed with another key, without reading KV', async () => {
    const PROFILES = kv();
    const env = { PROFILES, SESSION_SIGNING_KEY: KEY };
    expect((await handleFirstOpen(post(null), env)).status).toBe(401);
    expect((await handleFirstOpen(post(mintSessionToken('u1', 'other-key')), env)).status).toBe(401);
    expect(PROFILES.get).not.toHaveBeenCalled();
  });

  it('answers 405 to anything but POST', async () => {
    const res = await handleFirstOpen(post(mintSessionToken('u1', KEY), 'GET'), { PROFILES: kv(), SESSION_SIGNING_KEY: KEY });
    expect(res.status).toBe(405);
  });
});
