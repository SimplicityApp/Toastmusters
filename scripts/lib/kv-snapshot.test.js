// Oracle for #244, AC-2 and AC-3: one read of KV, with values, expiries and metadata.
import { describe, it, expect, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** The module, or {} while it does not exist yet, so each test fails on its own assertion. */
async function load(file) {
  return existsSync(join(here, file)) ? import(`./${file}`) : {};
}
const { readSnapshot } = await load('kv-snapshot.mjs');

const NOW = 1_800_000_000_000;
const NOW_S = NOW / 1000;

/**
 * A stand-in for wranglerKv: listEntries answers what `kv key list` prints ({ name,
 * expiration?, metadata? }), getMany a Map of values with null for one it can't read.
 */
function fakeKv(records, { unreadable = [] } = {}) {
  const store = new Map(Object.entries(records));
  return {
    listEntries: vi.fn(async (prefix = '') =>
      [...store]
        .filter(([name]) => name.startsWith(prefix ?? ''))
        .map(([name, record]) => ({
          name,
          ...(record.expiration ? { expiration: record.expiration } : {}),
          ...(record.metadata ? { metadata: record.metadata } : {}),
        }))
    ),
    getMany: vi.fn(async (keys) => new Map(keys.map((key) => [key, unreadable.includes(key) ? null : (store.get(key)?.value ?? null)]))),
  };
}

const RECORDS = {
  'club:c1': { value: JSON.stringify({ name: 'Downtown Speakers', code: 'DTSP7K2QM9' }) },
  'meeting:c1:99999-999:m1': { value: JSON.stringify({ title: 'Weekly' }), metadata: { speeches: 3, overtime: 1, title: 'Weekly' } },
  'move:zoom:u1': { value: JSON.stringify({ settings: {} }), expiration: NOW_S + 86_400 },
  'mystery:1': { value: 'something new' },
  'auth-handoff:abc': { value: 'u1', expiration: NOW_S + 60 },
  'agenda-ai:u1:2027-01-15': { value: '2', expiration: NOW_S + 3600 },
};

describe('readSnapshot', () => {
  it('holds every backed-up key with its value, expiry and metadata', async () => {
    const snapshot = await readSnapshot(fakeKv(RECORDS), { now: NOW });
    const byKey = new Map(snapshot.entries.map((entry) => [entry.key, entry]));

    expect([...byKey.keys()].sort()).toEqual(['club:c1', 'meeting:c1:99999-999:m1', 'move:zoom:u1', 'mystery:1']);
    expect(byKey.get('club:c1').value).toBe(RECORDS['club:c1'].value);
    expect(byKey.get('club:c1').expiration ?? null).toBeNull();
    expect(byKey.get('club:c1').metadata ?? null).toBeNull();
    expect(byKey.get('meeting:c1:99999-999:m1')).toMatchObject({ value: RECORDS['meeting:c1:99999-999:m1'].value, metadata: { speeches: 3, overtime: 1, title: 'Weekly' } });
    expect(byKey.get('move:zoom:u1')).toMatchObject({ value: RECORDS['move:zoom:u1'].value, expiration: NOW_S + 86_400 });
    expect(snapshot.takenAt).toBe(NOW);
  });

  it('never reads the short-lived keys (sign-in hand-offs, AI counters)', async () => {
    const kv = fakeKv(RECORDS);
    await readSnapshot(kv, { now: NOW });
    const asked = kv.getMany.mock.calls.flatMap(([keys]) => keys);
    expect(asked).toContain('club:c1');
    expect(asked).not.toContain('auth-handoff:abc');
    expect(asked).not.toContain('agenda-ai:u1:2027-01-15');
  });

  it('keeps a key with an unknown prefix and reports it', async () => {
    const snapshot = await readSnapshot(fakeKv(RECORDS), { now: NOW });
    expect(snapshot.entries.map((entry) => entry.key)).toContain('mystery:1');
    expect(snapshot.unknown).toEqual(['mystery:1']);
  });

  it('stops, naming the key, when a listed key that has not expired cannot be read', async () => {
    await expect(readSnapshot(fakeKv(RECORDS, { unreadable: ['club:c1'] }), { now: NOW })).rejects.toThrow(/club:c1/);
  });

  it('skips a listed key that expired before its value was read', async () => {
    const records = { ...RECORDS, 'move:zoom:u2': { value: 'x', expiration: NOW_S - 1 } };
    const snapshot = await readSnapshot(fakeKv(records, { unreadable: ['move:zoom:u2'] }), { now: NOW });
    expect(snapshot.entries.map((entry) => entry.key)).not.toContain('move:zoom:u2');
  });
});
