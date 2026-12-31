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

/** The migrations this ledger has not had, oldest first. */
function pendingMigrations(db, dir) {
  const known = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ledger_migrations'").get();
  const done = new Set(known ? db.prepare('SELECT name FROM ledger_migrations').all().map((row) => row.name) : []);
  return readdirSync(dir).filter((name) => name.endsWith('.sql') && !done.has(name)).sort();
}

/** Run the migrations this ledger has not had, each in one transaction. */
export function migrate(db, dir = MIGRATIONS) {
  db.exec('CREATE TABLE IF NOT EXISTS ledger_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const name of pendingMigrations(db, dir)) {
    inTransaction(db, () => {
      // Another command may have run it while this one waited its turn.
      if (db.prepare('SELECT 1 FROM ledger_migrations WHERE name = ?').get(name)) return;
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
 * Open the ledger, creating it on first use, readable by this user only. One
 * that is about to get a newer shape is copied first; with no copy, it is left
 * as it was.
 *
 * @param {string} path - from ledgerPath, or ':memory:' in tests
 * @param {{migrations?: string, onBackup?: (file: string) => void}} options
 *   onBackup: told where the copy is
 */
export function openLedger(path, { migrations = MIGRATIONS, onBackup = () => {} } = {}) {
  if (path !== ':memory:') {
    const checkout = checkoutOf(path);
    if (checkout) {
      throw new Error(`The ledger holds private contact data and cannot live inside a git checkout (${checkout}). Set OUTREACH_DB to a path outside it.`);
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  }
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    // The page can be open while a command runs: wait for the other to finish its write.
    db.exec('PRAGMA busy_timeout = 3000');
    const holdsSomething = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'clubs'").get();
    if (path !== ':memory:' && holdsSomething && pendingMigrations(db, migrations).length) onBackup(backupLedger(db, path, new Date(), 'before-update-'));
    migrate(db, migrations);
    if (path !== ':memory:') chmodSync(path, 0o600);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/** A dated copy beside the ledger, complete even while it is open. `label` says what it was made for. */
export function backupLedger(db, path, now = new Date(), label = '') {
  const dir = join(dirname(path), 'backups');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${basename(path, '.db')}-${label}${now.toISOString().replace(/[:.]/g, '-')}.db`);
  db.prepare('VACUUM INTO ?').run(file);
  chmodSync(file, 0o600);
  return file;
}
