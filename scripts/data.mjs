#!/usr/bin/env node
/**
 * The data safety net, run from the owner's Mac (#244): backups of KV, putting
 * back what is missing, a support lookup and a consistency report.
 *
 *   npm run data -- help
 *
 * Every command reads the whole PROFILES namespace once; only `restore --apply`
 * writes to it, and then only keys it no longer has. The procedure, and what we
 * store and for how long: docs/DATA.md.
 */

import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { BACKUP_DAYS, KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE, backupDir, backupKey, backupWarning, newBackupKey, pruneBackups, readBackup, runBackup, runRestore } from './lib/backup.mjs';
import { find, loadSnapshot, openCoreDb } from './lib/core-db.mjs';
import { keychainSecret } from './lib/keychain.mjs';
import { prefixOf } from './lib/kv-keys.mjs';
import { readSnapshot } from './lib/kv-snapshot.mjs';
import { fetchStripeSubscriptions, formatReconcile, reconcile } from './lib/reconcile.mjs';
import { wranglerKv } from './lib/wrangler-kv.mjs';

const STRIPE_KEYCHAIN_SERVICE = 'toastmusters-stripe-read-key';

const HELP = `Usage: npm run data -- <command> [--env production|dev]

  backup                       read every key and write one encrypted backup
  restore <file> [--only <prefix,prefix,…>]
                               list the keys in the backup that KV no longer has,
                               by prefix; --only: just those prefixes
  restore <file> --apply --forgotten <uid,uid,…|none> [--only …]
                               write those keys back, never over an existing one;
                               --forgotten: the users who asked to be forgotten
                               since the backup (docs/DATA.md), whose deleted data
                               stays deleted
  find <text>                  the account, club, membership and billing records for a
                               Zoom user ID, email, club ID or code, Stripe customer or
                               subscription
  reconcile                    every disagreement inside KV, and between KV and Stripe
  key                          make the backup key and keep it in the Keychain

--env defaults to production. Every command first deletes backups older than
${BACKUP_DAYS} days, except each environment's newest. Backups: ${backupDir()}`;

const OPTIONS = {
  env: { type: 'string', default: 'production' },
  forgotten: { type: 'string' },
  only: { type: 'string' },
  apply: { type: 'boolean' },
  help: { type: 'boolean' },
};

const say = (line = '') => console.log(line);

function need(value, what) {
  if (!value) throw new Error(`Needs ${what}. See "npm run data -- help".`);
  return value;
}

/** The uids from --forgotten: a comma list, PostHog's zoom:<uid> ids too (quoted or not), or "none". */
function forgottenList(text) {
  if (text === undefined) return undefined;
  if (text.trim() === 'none') return [];
  const uids = text
    .split(/[\s,]+/)
    .map((id) => id.replace(/^["']+|["']+$/g, '').replace(/^zoom:/, ''))
    .filter(Boolean);
  if (!uids.length) throw new Error('--forgotten needs the uids, or "none" when PostHog shows nobody since the backup.');
  return uids;
}

const commands = {
  async backup({ kv, env }) {
    const result = await runBackup({ kv, env, dir: backupDir(), key: backupKey() });
    say(`${result.count} keys backed up to ${result.file}`);
    if (result.unknown.length) say(`${result.unknown.length} key(s) under a prefix scripts/lib/kv-keys.mjs doesn't list, backed up anyway: ${result.unknown.join(', ')}`);
    if (result.deleted.length) say(`${result.deleted.length} backup(s) older than ${BACKUP_DAYS} days deleted.`);
  },

  async restore({ kv, env, args, flags }) {
    const file = need(args[0], 'a backup file');
    const key = backupKey();
    const backup = readBackup(file, key);
    if (backup.env !== env) throw new Error(`That is a ${backup.env} backup; add --env ${backup.env} to restore it there.`);
    const only = flags.only?.split(',').map((prefix) => prefix.trim()).filter(Boolean);
    const result = await runRestore({ kv, file, key, apply: flags.apply, forgotten: forgottenList(flags.forgotten), only });
    for (const name of result.missing) say(`  ${name}`);
    const byPrefix = new Map();
    for (const name of result.missing) {
      const prefix = prefixOf(name)?.prefix ?? '(unknown prefix)';
      byPrefix.set(prefix, (byPrefix.get(prefix) ?? 0) + 1);
    }
    for (const [prefix, count] of byPrefix) say(`${String(count).padStart(6)}  ${prefix}`);
    say(`Backup of ${new Date(result.takenAt).toISOString()}: ${result.missing.length} key(s) missing from ${env}; ${result.expired} expired since, ${result.forgotten} skipped for users who asked to be forgotten.`);
    if (result.unmatched.length) {
      console.error(`Warning: no key in the backup belongs to ${result.unmatched.join(', ')}. Check those ids; only a user who installed after the backup has none.`);
    }
    if (result.missing.length && !only?.length) {
      say('Missing also means deleted on purpose since the backup: a removed or unblocked member, a rotated join code, a deleted grant. Use --only with the prefixes that were lost (docs/DATA.md).');
    }
    say(flags.apply ? `${result.written} key(s) written.` : 'Nothing written; add --apply and --forgotten to write them.');
  },

  async find({ kv, args }) {
    const text = need(args.join(' '), 'something to look for');
    const db = openCoreDb();
    loadSnapshot(db, await readSnapshot(kv));
    const found = find(db, text);
    if (!found) {
      say(`Nothing matches "${text}".`);
      process.exitCode = 1;
      return;
    }
    say(JSON.stringify(found, null, 2));
  },

  async reconcile({ kv, env }) {
    const snapshot = await readSnapshot(kv);
    const stripeKey = (process.env.STRIPE_READ_KEY ?? '').trim() || keychainSecret(STRIPE_KEYCHAIN_SERVICE, env);
    const result = await reconcile(snapshot, stripeKey ? { stripeSubscriptions: await fetchStripeSubscriptions(stripeKey) } : {});
    // The records that don't fit the core schema, by key and rule.
    const { problems } = loadSnapshot(openCoreDb(), snapshot);
    for (const { key, rule } of problems) say(`does not fit the schema: ${key}: ${rule}`);
    say(formatReconcile(result));
    if (result.findings.length || problems.length) process.exitCode = 1;
  },

  key() {
    if (backupKey()) throw new Error(`There is a backup key already (service ${KEYCHAIN_SERVICE}). Backups made with it need it; it is not replaced.`);
    if (process.platform !== 'darwin') throw new Error('No Keychain here. Set TM_BACKUP_KEY to the output of: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"');
    const made = spawnSync('security', ['add-generic-password', '-a', KEYCHAIN_ACCOUNT, '-s', KEYCHAIN_SERVICE, '-w', newBackupKey()], { stdio: 'inherit' });
    if (made.status !== 0) throw new Error('The Keychain refused the key.');
    say('Backup key made and kept in the login Keychain. Copy it into your password manager now; without it no backup can be read:');
    say(`  security find-generic-password -a ${KEYCHAIN_ACCOUNT} -s ${KEYCHAIN_SERVICE} -w`);
  },
};

async function main() {
  const { values: flags, positionals } = parseArgs({ options: OPTIONS, allowPositionals: true });
  const [name, ...args] = positionals;
  if (flags.help || !name || name === 'help') return say(HELP);
  const command = Object.hasOwn(commands, name) ? commands[name] : null;
  if (!command) throw new Error(`No command "${name}". See "npm run data -- help".`);

  pruneBackups(backupDir());
  const warning = backupWarning(backupDir());
  if (warning) console.error(`Warning: ${warning}`);
  const env = flags.env;
  const kv = name === 'key' ? null : wranglerKv({ env });
  await command({ kv, env, args, flags });
}

main().catch((error) => {
  console.error(error?.message || String(error));
  process.exitCode = 1;
});
