/**
 * The outreach ledger's file: where it is, opening it, and moving it to the
 * newest shape.
 *
 * The repository is public and the ledger holds people's addresses, so it
 * lives outside the repository and `openLedger` refuses a path inside one.
 * SQLite through Node's own `node:sqlite` (Node 22.13 or later): no dependency,
 * and the same SQL runs on Cloudflare D1 when the ledger moves there (#244).
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'outreach', 'migrations');

/** The ledger's path: OUTREACH_DB, else this user's own application data. */
export function ledgerPath(env = process.env, { platform = process.platform, home = homedir() } = {}) {
  if (env.OUTREACH_DB?.trim()) return resolve(env.OUTREACH_DB.trim());
  const base =
    platform === 'darwin'
      ? join(home, 'Library', 'Application Support', 'Toastmusters')
      : join(env.XDG_DATA_HOME?.trim() || join(home, '.local', 'share'), 'toastmusters');
  return join(base, 'outreach.db');
}

/** Where a path really is: links followed as far as it exists. */
function realPath(path) {
  if (existsSync(path)) return realpathSync(path);
  return path === dirname(path) ? path : join(realPath(dirname(path)), basename(path));
}

/** The git checkout a path sits in, or null. */
export function checkoutOf(path) {
  for (let dir = dirname(realPath(resolve(path))); ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dir === dirname(dir)) return null;
  }
}

/** Run the migrations this ledger has not had, each in one transaction. */
export function migrate(db, dir = MIGRATIONS) {
  db.exec('CREATE TABLE IF NOT EXISTS ledger_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const done = new Set(db.prepare('SELECT name FROM ledger_migrations').all().map((row) => row.name));
  const files = readdirSync(dir).filter((name) => name.endsWith('.sql')).sort();
  for (const name of files) {
    if (done.has(name)) continue;
    inTransaction(db, () => {
      db.exec(readFileSync(join(dir, name), 'utf8'));
      db.prepare('INSERT INTO ledger_migrations (name, applied_at) VALUES (?, ?)').run(name, new Date().toISOString());
    });
  }
}

/** Run `work`; keep all of what it wrote, or none of it. */
export function inTransaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** SQLite's own words for a value the ledger does not take, as a person would say it. */
export function plainly(message) {
  const check = message.match(/CHECK constraint failed: (\w+) IN \(([^)]*)\)/);
  if (check) return `${check[1]} must be one of: ${check[2].replace(/'/g, '').replace(/\s+/g, ' ').trim()}.`;
  return /UNIQUE constraint failed: clubs\.club_number/.test(message) ? 'Another club in the ledger has that club number.' : message;
}

/**
 * Open the ledger, creating it on first use, readable by this user only.
 *
 * @param {string} path - from ledgerPath, or ':memory:' in tests
 */
export function openLedger(path) {
  if (path !== ':memory:') {
    const checkout = checkoutOf(path);
    if (checkout) {
      throw new Error(`The ledger holds private contact data and cannot live inside a git checkout (${checkout}). Set OUTREACH_DB to a path outside it.`);
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  }
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  // The page can be open while a command runs: wait for the other to finish its write.
  db.exec('PRAGMA busy_timeout = 3000');
  migrate(db);
  if (path !== ':memory:') chmodSync(path, 0o600);
  return db;
}

/** A dated copy beside the ledger, complete even while it is open. */
export function backupLedger(db, path, now = new Date()) {
  const dir = join(dirname(path), 'backups');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${basename(path, '.db')}-${now.toISOString().replace(/[:.]/g, '-')}.db`);
  db.prepare('VACUUM INTO ?').run(file);
  chmodSync(file, 0o600);
  return file;
}
