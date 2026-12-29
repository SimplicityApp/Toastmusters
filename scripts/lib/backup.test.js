// Oracle for #244: backup (AC-2 to AC-5), restore (AC-6) and the privacy policy (AC-10).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { purgeUserData } from '../../worker/user-data.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

/** The module, or {} while it does not exist yet, so each test fails on its own assertion. */
async function load(file) {
  return existsSync(join(here, file)) ? import(`./${file}`) : {};
}
const { BACKUP_DAYS, newBackupKey, runBackup, readBackup, runRestore, backupWarning } = await load('backup.mjs');

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const NOW_S = NOW / 1000;

/** A stand-in for wranglerKv over a Map of { value, expiration?, metadata? }. */
function fakeKv(records = {}, { unreadable = [] } = {}) {
  const store = new Map(Object.entries(records));
  return {
    store,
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
    putMany: vi.fn(async (entries) => {
      for (const { key, value, expiration, metadata } of entries) store.set(key, { value, expiration, metadata });
    }),
  };
}

const written = (kv) => kv.putMany.mock.calls.flatMap(([entries]) => entries);

const RECORDS = {
  'club:c1': { value: JSON.stringify({ name: 'Downtown Speakers', code: 'DTSP7K2QM9', billingEmail: 'treasurer@downtown.example' }) },
  'contact:zoom:u1': { value: JSON.stringify({ email: 'ana.owner@example.com', firstName: 'Ana', lastName: 'Owner' }) },
  'meeting:c1:99999-999:m1': { value: JSON.stringify({ title: 'Weekly' }), metadata: { speeches: 3, overtime: 1, title: 'Weekly' } },
  'move:zoom:u1': { value: JSON.stringify({ settings: { theme: 'dark' } }), expiration: NOW_S + 30 * 86_400 },
  'auth-handoff:abc': { value: 'u1', expiration: NOW_S + 60 },
};
const BACKED_UP = ['club:c1', 'contact:zoom:u1', 'meeting:c1:99999-999:m1', 'move:zoom:u1'];

let dir;
let key;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tm-backups-'));
  key = newBackupKey?.();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A backup taken at `at`, its file dated to match. */
async function backupAt(at, { env = 'production', kv = fakeKv(RECORDS) } = {}) {
  const result = await runBackup({ kv, env, dir, key, now: at });
  utimesSync(result.file, new Date(at), new Date(at));
  return result.file;
}

describe('backup (AC-2)', () => {
  it('writes one file holding the value, expiry and metadata of every key but the short-lived ones', async () => {
    const { file } = await runBackup({ kv: fakeKv(RECORDS), env: 'production', dir, key, now: NOW });
    expect(readdirSync(dir).map((name) => join(dir, name))).toEqual([file]);

    const backup = readBackup(file, key);
    expect(backup.env).toBe('production');
    const byKey = new Map(backup.entries.map((entry) => [entry.key, entry]));
    expect([...byKey.keys()].sort()).toEqual(BACKED_UP);
    for (const name of BACKED_UP) expect(byKey.get(name).value).toBe(RECORDS[name].value);
    expect(byKey.get('meeting:c1:99999-999:m1').metadata).toEqual({ speeches: 3, overtime: 1, title: 'Weekly' });
    expect(byKey.get('move:zoom:u1').expiration).toBe(NOW_S + 30 * 86_400);
  });

  it('is readable by this user only', async () => {
    const { file } = await runBackup({ kv: fakeKv(RECORDS), env: 'production', dir, key, now: NOW });
    expect(statSync(file).mode & 0o077).toBe(0);
  });

  it('holds no key name or value as plain text', async () => {
    const { file } = await runBackup({ kv: fakeKv(RECORDS), env: 'production', dir, key, now: NOW });
    const bytes = readFileSync(file);
    for (const text of ['club:', 'contact:zoom:', 'meeting:', 'ana.owner@example.com', 'treasurer@downtown.example', 'Downtown Speakers', 'DTSP7K2QM9', 'Weekly']) {
      expect(bytes.includes(Buffer.from(text)), text).toBe(false);
    }
  });
});

describe('backup refuses (AC-3)', () => {
  it('stops when the Keychain has no key, writing nothing and deleting no old backup', async () => {
    const old = await backupAt(NOW - 40 * DAY);
    await expect(runBackup({ kv: fakeKv(RECORDS), env: 'production', dir, key: '', now: NOW })).rejects.toThrow(/keychain/i);
    expect(readdirSync(dir).map((name) => join(dir, name))).toEqual([old]);
  });

  it('stops when the folder is inside a git checkout', async () => {
    const inside = join(root, `.tm-backup-test-${process.pid}`);
    try {
      await expect(runBackup({ kv: fakeKv(RECORDS), env: 'production', dir: inside, key, now: NOW })).rejects.toThrow(/git checkout/i);
      expect(existsSync(inside) ? readdirSync(inside) : []).toEqual([]);
    } finally {
      rmSync(inside, { recursive: true, force: true });
    }
  });

  it("stops, naming the key, when a listed key's value can't be read and it hasn't expired", async () => {
    const old = await backupAt(NOW - 40 * DAY);
    const kv = fakeKv(RECORDS, { unreadable: ['club:c1'] });
    await expect(runBackup({ kv, env: 'production', dir, key, now: NOW })).rejects.toThrow(/club:c1/);
    expect(readdirSync(dir).map((name) => join(dir, name))).toEqual([old]);
  });
});

describe('old backups (AC-4)', () => {
  it('keeps backups for 30 days and deletes older ones after a backup succeeds', async () => {
    expect(BACKUP_DAYS).toBe(30);
    const forty = await backupAt(NOW - 40 * DAY);
    const thirtyOne = await backupAt(NOW - 31 * DAY);
    const ten = await backupAt(NOW - 10 * DAY);
    const today = await backupAt(NOW);

    expect(existsSync(forty)).toBe(false);
    expect(existsSync(thirtyOne)).toBe(false);
    expect(existsSync(ten)).toBe(true);
    expect(existsSync(today)).toBe(true);
  });

  it("never deletes an environment's newest backup, however old", async () => {
    const lastProduction = await backupAt(NOW - 40 * DAY, { env: 'production' });
    const dev = await backupAt(NOW, { env: 'dev' });
    expect(existsSync(lastProduction)).toBe(true);
    expect(existsSync(dev)).toBe(true);
  });
});

describe('backupWarning (AC-5)', () => {
  it('warns when there is no production backup', () => {
    expect(backupWarning(dir, NOW)).toMatch(/backup/i);
  });

  it('warns when the newest production backup is more than 3 days old, even with a fresh dev one', async () => {
    await backupAt(NOW - 4 * DAY, { env: 'production' });
    await backupAt(NOW, { env: 'dev' });
    expect(backupWarning(dir, NOW)).toMatch(/backup/i);
  });

  it('says nothing when the newest production backup is 3 days old or less', async () => {
    await backupAt(NOW - 5 * DAY, { env: 'production' });
    await backupAt(NOW - 2 * DAY, { env: 'production' });
    expect(backupWarning(dir, NOW)).toBeNull();
  });
});

describe('restore (AC-6)', () => {
  it('refuses a changed file, writing nothing', async () => {
    const file = await backupAt(NOW);
    const bytes = readFileSync(file);
    bytes[Math.floor(bytes.length / 2)] ^= 0xff;
    writeFileSync(file, bytes);
    const kv = fakeKv();
    await expect(runRestore({ kv, file, key, apply: true, forgotten: [], now: NOW })).rejects.toThrow();
    expect(kv.putMany).not.toHaveBeenCalled();
  });

  it('refuses the wrong key, writing nothing', async () => {
    const file = await backupAt(NOW);
    const kv = fakeKv();
    await expect(runRestore({ kv, file, key: newBackupKey(), apply: true, forgotten: [], now: NOW })).rejects.toThrow();
    expect(kv.putMany).not.toHaveBeenCalled();
  });

  it('without --apply lists the missing keys and writes nothing', async () => {
    const file = await backupAt(NOW);
    const kv = fakeKv({ 'club:c1': { value: '{"changed":true}' }, 'contact:zoom:u1': RECORDS['contact:zoom:u1'] });
    const result = await runRestore({ kv, file, key, now: NOW + DAY });
    expect([...result.missing].sort()).toEqual(['meeting:c1:99999-999:m1', 'move:zoom:u1']);
    expect(kv.putMany).not.toHaveBeenCalled();
  });

  it('with --apply writes only the missing keys, with their expiry and metadata, never overwriting one', async () => {
    const file = await backupAt(NOW);
    const kv = fakeKv({ 'club:c1': { value: '{"changed":true}' } });
    await runRestore({ kv, file, key, apply: true, forgotten: [], now: NOW + DAY });

    const entries = written(kv);
    expect(entries.map((entry) => entry.key).sort()).toEqual(['contact:zoom:u1', 'meeting:c1:99999-999:m1', 'move:zoom:u1']);
    expect(entries.find((entry) => entry.key === 'meeting:c1:99999-999:m1')).toMatchObject({
      value: RECORDS['meeting:c1:99999-999:m1'].value,
      metadata: { speeches: 3, overtime: 1, title: 'Weekly' },
    });
    expect(entries.find((entry) => entry.key === 'move:zoom:u1')).toMatchObject({ value: RECORDS['move:zoom:u1'].value, expiration: NOW_S + 30 * 86_400 });
    expect(kv.store.get('club:c1').value).toBe('{"changed":true}');
  });

  it('skips keys that have expired since the backup', async () => {
    const file = await backupAt(NOW);
    const kv = fakeKv();
    await runRestore({ kv, file, key, apply: true, forgotten: [], now: NOW + 31 * DAY });
    const keys = written(kv).map((entry) => entry.key);
    expect(keys).toContain('club:c1');
    expect(keys).not.toContain('move:zoom:u1');
  });

  it('will not apply without the list of users who asked to be forgotten', async () => {
    const file = await backupAt(NOW);
    const kv = fakeKv();
    await expect(runRestore({ kv, file, key, apply: true, now: NOW })).rejects.toThrow();
    expect(kv.putMany).not.toHaveBeenCalled();
  });

  it('for a forgotten user skips exactly the keys purgeUserData deletes, and restores their club membership', async () => {
    const user = (uid) => ({
      [`profile:zoom:${uid}`]: { value: '{"timing":{}}' },
      [`contact:zoom:${uid}`]: { value: JSON.stringify({ email: `${uid}@example.com`, firstName: 'A', lastName: 'B' }) },
      [`move:zoom:${uid}`]: { value: '{}', expiration: NOW_S + 60 * 86_400 },
      [`optin:zoom:${uid}`]: { value: '1' },
      [`optout:zoom:${uid}`]: { value: '1' },
      [`maillog:zoom:${uid}`]: { value: '{"c":{}}' },
      [`seen:zoom:${uid}`]: { value: '{"firstSeen":1}' },
      [`club-of:zoom:${uid}`]: { value: '{"clubId":"c1","at":1}' },
      [`club-member:c1:zoom:${uid}`]: { value: '{"role":"member","displayName":"A B","addedAt":1}' },
      [`stripe:customer-by-uid:zoom:${uid}`]: { value: `cus_${uid}` },
      [`entitlement:zoom:${uid}`]: { value: '{"plan":"pro","status":"canceled"}' },
      [`grant:zoom:${uid}`]: { value: '{"reason":"tester"}' },
    });
    const records = { ...user('u_gone'), ...user('u_stay'), 'club:c1': RECORDS['club:c1'] };
    const file = await backupAt(NOW, { kv: fakeKv(records) });

    // What the Worker deletes when Zoom says not to keep this user's data.
    const deleted = new Set();
    await purgeUserData({ PROFILES: { delete: async (name) => deleted.add(name) } }, 'u_gone');
    const purged = Object.keys(records).filter((name) => deleted.has(name));
    expect(purged.length).toBeGreaterThan(0);

    const kv = fakeKv();
    await runRestore({ kv, file, key, apply: true, forgotten: ['u_gone'], now: NOW + DAY });
    const keys = written(kv).map((entry) => entry.key).sort();
    expect(keys).toEqual(Object.keys(records).filter((name) => !deleted.has(name)).sort());
    expect(keys).toContain('club-member:c1:zoom:u_gone');
    expect(keys).toContain('club-of:zoom:u_gone');
    expect(keys).toContain('contact:zoom:u_stay');
  });
});

describe('the privacy policy (AC-10)', () => {
  const html = readFileSync(join(root, 'apps', 'zoom-app', 'public', 'privacy.html'), 'utf8');
  const section4 = html.slice(html.indexOf('<h2>4.'), html.indexOf('<h2>5.'));
  const sentences = section4
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .split(/(?<=\.)\s/);

  it('names, in section 4, the number of days the backup code keeps backups', () => {
    expect(typeof BACKUP_DAYS).toBe('number');
    const days = new RegExp(`\\b${BACKUP_DAYS} days\\b`);
    expect(sentences.some((sentence) => /backup/i.test(sentence) && days.test(sentence))).toBe(true);
  });

  it('says, in section 4, that a club membership stays after the app is removed', () => {
    expect(sentences.some((sentence) => /club membership/i.test(sentence) && /(remov|uninstall)/i.test(sentence))).toBe(true);
  });
});
