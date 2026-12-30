// #244 verify: what restore and pruning do beyond the oracle (backup.test.js):
// putting back only chosen prefixes, warning about a forgotten id the backup
// doesn't know, pruning without a new backup, and no partial file left behind.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BACKUP_DAYS, newBackupKey, pruneBackups, runBackup, runRestore } from './backup.mjs';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

function fakeKv(records = {}) {
  const store = new Map(Object.entries(records));
  return {
    store,
    listEntries: vi.fn(async (prefix = '') => [...store.keys()].filter((name) => name.startsWith(prefix ?? '')).map((name) => ({ name }))),
    getMany: vi.fn(async (keys) => new Map(keys.map((key) => [key, store.get(key)?.value ?? null]))),
    putMany: vi.fn(async (entries) => {
      for (const { key, value } of entries) store.set(key, { value });
    }),
  };
}

const RECORDS = {
  'club:c1': { value: '{"name":"Club","code":"OLDCODE"}' },
  'club-by-code:OLDCODE': { value: 'c1' },
  'club-member:c1:zoom:u_removed': { value: '{"role":"member"}' },
  'club-of:zoom:u_removed': { value: '{"clubId":"c1"}' },
  'meeting:c1:1:m1': { value: '{}' },
  'profile:zoom:u_gone': { value: '{}' },
};

let dir;
let key;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tm-restore-'));
  key = newBackupKey();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('restore --only', () => {
  it('puts back only the keys under the chosen prefixes, so on-purpose deletions stay deleted', async () => {
    const { file } = await runBackup({ kv: fakeKv(RECORDS), env: 'production', dir, key, now: NOW });
    // Since the backup: the member was removed, the code rotated, and the meeting archive lost.
    const kv = fakeKv({ 'club:c1': RECORDS['club:c1'], 'profile:zoom:u_gone': RECORDS['profile:zoom:u_gone'] });
    const result = await runRestore({ kv, file, key, apply: true, forgotten: [], only: ['meeting:'], now: NOW + DAY });
    expect(result.missing).toEqual(['meeting:c1:1:m1']);
    expect([...kv.store.keys()].sort()).toEqual(['club:c1', 'meeting:c1:1:m1', 'profile:zoom:u_gone']);
  });

  it('without --only lists every missing key', async () => {
    const { file } = await runBackup({ kv: fakeKv(RECORDS), env: 'production', dir, key, now: NOW });
    const result = await runRestore({ kv: fakeKv(), file, key, now: NOW + DAY });
    expect(result.missing.sort()).toEqual(Object.keys(RECORDS).sort());
  });
});

describe('restore --forgotten', () => {
  it('names a forgotten id with no key in the backup, such as one pasted with its quotes', async () => {
    const { file } = await runBackup({ kv: fakeKv(RECORDS), env: 'production', dir, key, now: NOW });
    const result = await runRestore({ kv: fakeKv(), file, key, forgotten: ['u_gone', '"u_gone"'], now: NOW + DAY });
    expect(result.unmatched).toEqual(['"u_gone"']);
    expect(result.missing).not.toContain('profile:zoom:u_gone');
  });
});

describe('pruneBackups', () => {
  it('deletes backups past BACKUP_DAYS on its own, keeping each environment newest', () => {
    const name = (env, at) => `${env}-${new Date(at).toISOString().replace(/[:.]/g, '-')}.tmbackup`;
    const old = NOW - (BACKUP_DAYS + 5) * DAY;
    for (const file of [name('production', old), name('production', old - DAY), name('dev', old)]) writeFileSync(join(dir, file), 'x');
    pruneBackups(dir, NOW);
    expect(readdirSync(dir).sort()).toEqual([name('dev', old), name('production', old)].sort());
  });
});

describe('runBackup', () => {
  it('leaves no partial file behind when the write fails', async () => {
    const kv = fakeKv(RECORDS);
    const file = join(dir, `production-${new Date(NOW).toISOString().replace(/[:.]/g, '-')}.tmbackup.part`);
    writeFileSync(file, 'in the way');
    await expect(runBackup({ kv, env: 'production', dir, key, now: NOW })).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });
});
