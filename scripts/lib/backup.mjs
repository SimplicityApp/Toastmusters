/**
 * Encrypted backups of the PROFILES namespace, and putting back what is
 * missing from one (#244). Run from the owner's Mac by `npm run data`.
 *
 * A backup is one file per run, `<env>-<time>.tmbackup`: the snapshot
 * (kv-snapshot.mjs) as gzipped JSON, sealed with AES-256-GCM. The key is 32
 * random bytes in the login Keychain (service `toastmusters-backup-key`); the
 * owner keeps a second copy in their password manager, because without it the
 * files are useless. They hold every stored email address, so they live
 * outside any git checkout, readable by this user only, and go after
 * BACKUP_DAYS days. An environment's newest backup is never deleted, however
 * old, so a Mac that stopped backing up still has the last one.
 *
 * Restore only adds: it writes the keys KV no longer has, with their expiry
 * and metadata, and never overwrites one. It never brings back what an
 * uninstall deleted: for each user who asked to be forgotten since the backup
 * (PostHog's `zoom_user_data_purged`), it skips exactly the keys
 * purgeUserData deletes. Their club membership and billing records stay,
 * as they do in KV. A key the Worker deleted on purpose since the backup (a
 * removed member, a rotated join code, a deleted grant) is missing too, so
 * restore also takes `only`, the prefixes to put back.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { purgeUserData } from '../../worker/user-data.js';
import { keychainSecret } from './keychain.mjs';
import { readSnapshot } from './kv-snapshot.mjs';
import { checkoutOf } from './outreach/db.mjs';

/** How long backups are kept. The privacy policy names the same number. */
export const BACKUP_DAYS = 30;
/** Older than this, every `npm run data` command says so. */
export const STALE_DAYS = 3;

export const KEYCHAIN_SERVICE = 'toastmusters-backup-key';
export const KEYCHAIN_ACCOUNT = 'backups';

const DAY = 24 * 60 * 60 * 1000;
const VERSION = Buffer.from([1]);
const IV_BYTES = 12;
const TAG_BYTES = 16;
// KV refuses an expiry less than 60 seconds away.
const MIN_TTL_MS = 60 * 1000;
const NAME = /^(production|dev)-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.tmbackup$/;

/** A new key: 32 random bytes, base64. */
export function newBackupKey() {
  return randomBytes(32).toString('base64');
}

/** The backup key: TM_BACKUP_KEY, else the Keychain item, else ''. */
export function backupKey(env = process.env, options = {}) {
  return (env.TM_BACKUP_KEY ?? '').trim() || keychainSecret(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT, options);
}

/** Where backups go: TM_BACKUP_DIR, else this user's own application data. */
export function backupDir(env = process.env, { platform = process.platform, home = homedir() } = {}) {
  if (env.TM_BACKUP_DIR?.trim()) return resolve(env.TM_BACKUP_DIR.trim());
  const base =
    platform === 'darwin'
      ? join(home, 'Library', 'Application Support', 'Toastmusters')
      : join(env.XDG_DATA_HOME?.trim() || join(home, '.local', 'share'), 'toastmusters');
  return join(base, 'backups');
}

function keyBytes(key) {
  if (!key) {
    throw new Error(`No backup key in the Keychain (service ${KEYCHAIN_SERVICE}). Make one with "npm run data -- key".`);
  }
  const bytes = Buffer.from(key, 'base64');
  if (bytes.length !== 32) throw new Error('The backup key is not 32 bytes of base64.');
  return bytes;
}

/** The backups in a folder, newest first: { file, env, at }. */
export function listBackups(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((name) => {
      const match = name.match(NAME);
      if (!match) return null;
      const [, env, date, h, m, s, ms] = match;
      return { file: join(dir, name), env, at: Date.parse(`${date}T${h}:${m}:${s}.${ms}Z`) };
    })
    .filter(Boolean)
    .sort((a, b) => b.at - a.at);
}

/** Delete backups older than BACKUP_DAYS, except each environment's newest. Every `npm run data` command runs it. */
export function pruneBackups(dir, now = Date.now()) {
  const newest = new Set();
  const deleted = [];
  for (const backup of listBackups(dir)) {
    if (!newest.has(backup.env)) {
      newest.add(backup.env);
      continue;
    }
    if (backup.at < now - BACKUP_DAYS * DAY) {
      rmSync(backup.file);
      deleted.push(backup.file);
    }
  }
  return deleted;
}

function seal(payload, key) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(VERSION);
  const sealed = Buffer.concat([cipher.update(gzipSync(Buffer.from(JSON.stringify(payload)))), cipher.final()]);
  return Buffer.concat([VERSION, iv, cipher.getAuthTag(), sealed]);
}

/** A backup file's contents: { env, takenAt, entries, unknown }. Throws on a changed file or the wrong key. */
export function readBackup(file, key) {
  const bytes = readFileSync(file);
  if (bytes.length < 1 + IV_BYTES + TAG_BYTES || bytes[0] !== VERSION[0]) throw new Error(`${file} is not a backup file.`);
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyBytes(key), bytes.subarray(1, 1 + IV_BYTES));
    decipher.setAAD(VERSION);
    decipher.setAuthTag(bytes.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES));
    const plain = Buffer.concat([decipher.update(bytes.subarray(1 + IV_BYTES + TAG_BYTES)), decipher.final()]);
    return JSON.parse(gunzipSync(plain).toString('utf8'));
  } catch (error) {
    if (/backup key/.test(error.message)) throw error;
    throw new Error(`${file} could not be opened: it was changed, or the key is wrong.`);
  }
}

/**
 * Read every key and write one encrypted backup, then delete the old ones.
 * Refuses, writing and deleting nothing, without a key, inside a git checkout,
 * or when a live key can't be read.
 *
 * @param {{kv: Object, env: 'production'|'dev', dir: string, key: string, now?: number}} options
 * @returns {Promise<{file: string, count: number, unknown: string[], deleted: string[]}>}
 */
export async function runBackup({ kv, env, dir, key, now = Date.now() }) {
  const bytes = keyBytes(key);
  const checkout = checkoutOf(join(dir, 'backup'));
  if (checkout) {
    throw new Error(`Backups hold every stored email address and cannot live inside a git checkout (${checkout}). Set TM_BACKUP_DIR to a folder outside it.`);
  }

  const snapshot = await readSnapshot(kv, { now });
  const file = join(dir, `${env}-${new Date(now).toISOString().replace(/[:.]/g, '-')}.tmbackup`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const part = `${file}.part`;
  try {
    writeFileSync(part, seal({ env, ...snapshot }, bytes), { mode: 0o600, flag: 'wx' });
    renameSync(part, file);
  } catch (error) {
    rmSync(part, { force: true });
    throw error;
  }

  return { file, count: snapshot.entries.length, unknown: snapshot.unknown, deleted: pruneBackups(dir, now) };
}

/** A warning when the newest production backup is missing or over STALE_DAYS old, else null. */
export function backupWarning(dir, now = Date.now()) {
  const newest = listBackups(dir).find((backup) => backup.env === 'production');
  if (!newest) return `There is no production backup in ${dir}. Run "npm run data -- backup".`;
  const age = now - newest.at;
  if (age <= STALE_DAYS * DAY) return null;
  return `The newest production backup is ${Math.floor(age / DAY)} days old. Run "npm run data -- backup".`;
}

/** The keys purgeUserData deletes for these users, from the Worker's own code. */
async function purgedKeys(uids) {
  const keys = new Set();
  const PROFILES = { delete: async (name) => keys.add(name) };
  for (const uid of uids) await purgeUserData({ PROFILES }, uid);
  return keys;
}

/**
 * Put back the keys KV no longer has. Without `apply` it only lists them.
 *
 * @param {{kv: Object, file: string, key: string, apply?: boolean, forgotten?: string[], only?: string[], now?: number}} options
 *   `forgotten`: the uids of users who asked to be forgotten since the backup; required with `apply`
 *   `only`: when given, just the keys under these prefixes
 * @returns {Promise<{env: string, takenAt: number, missing: string[], expired: number, forgotten: number, unmatched: string[], written: number}>}
 *   `unmatched`: forgotten uids with no key in the backup at all, most likely a mistyped id
 */
export async function runRestore({ kv, file, key, apply = false, forgotten, only, now = Date.now() }) {
  if (apply && !Array.isArray(forgotten)) {
    throw new Error('Restoring needs the list of users who asked to be forgotten since the backup (--forgotten), so their data stays deleted.');
  }
  const backup = readBackup(file, key);
  const purged = await purgedKeys(forgotten ?? []);

  const live = backup.entries.filter((entry) => !(entry.expiration && entry.expiration * 1000 <= now + MIN_TTL_MS));
  const wanted = live.filter((entry) => !purged.has(entry.key));
  const existing = new Set((await kv.listEntries()).map((entry) => entry.name));
  const chosen = (entry) => !only?.length || only.some((prefix) => entry.key.startsWith(prefix));
  const missing = wanted.filter((entry) => !existing.has(entry.key) && chosen(entry));
  const unmatched = (forgotten ?? []).filter((uid) => !backup.entries.some((entry) => entry.key.endsWith(`:zoom:${uid}`)));

  if (apply && missing.length) {
    await kv.putMany(missing.map(({ key: name, value, expiration, metadata }) => ({ key: name, value, expiration, metadata })));
  }
  return {
    env: backup.env,
    takenAt: backup.takenAt,
    missing: missing.map((entry) => entry.key),
    expired: backup.entries.length - live.length,
    forgotten: live.length - wanted.length,
    unmatched,
    written: apply ? missing.length : 0,
  };
}
