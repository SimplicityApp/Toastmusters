import { describe, it, expect, vi } from 'vitest';
import { markSeen, seenKey } from './seen.js';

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
