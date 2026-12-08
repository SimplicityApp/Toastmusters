#!/usr/bin/env node
/**
 * Seed `seen:zoom:<uid>` (worker/seen.js) for Zoom accounts that used the timer
 * before the Worker kept that record, so they count as known and the guided
 * tour never starts by itself for them.
 *
 * The uids come from PostHog, one per line (a `zoom:` prefix is fine), e.g. the
 * HogQL query
 *   SELECT DISTINCT distinct_id FROM events WHERE distinct_id LIKE 'zoom:%'
 * saved to a file. Keys that already exist are left alone: a real session
 * wrote them, with the real first-seen time.
 *
 * Dry run by default; --apply writes. `--env dev` for dev; no --env is
 * production, which is production data: run it only with the owner's OK.
 *
 *   node scripts/seed-seen-accounts.mjs --file uids.txt --env dev
 *   node scripts/seed-seen-accounts.mjs --file uids.txt --env dev --apply
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BINDING = 'PROFILES';
const PREFIX = 'seen:zoom:';
// Zoom user ids are short tokens; anything else in the file is not one.
const UID = /^[A-Za-z0-9_-]{6,64}$/;

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') flags.apply = true;
    else if (arg === '--file' || arg === '--env') flags[arg.slice(2)] = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!flags.file) throw new Error('--file <uids.txt> is required');
  return flags;
}

function wrangler(args) {
  const result = spawnSync('npx', ['wrangler', ...args], { encoding: 'utf8' });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || '');
    throw new Error(`wrangler ${args.join(' ')} failed with status ${result.status}`);
  }
  return result.stdout ?? '';
}

/** The uids in the file, `zoom:` stripped, deduplicated; and what was skipped. */
export function readUids(text) {
  const uids = new Set();
  const skipped = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^"|"$/g, '');
    if (!line || line === 'distinct_id') continue;
    const uid = line.startsWith('zoom:') ? line.slice('zoom:'.length) : line;
    if (UID.test(uid)) uids.add(uid);
    else skipped.push(line);
  }
  return { uids: [...uids], skipped };
}

function main() {
  const flags = parseArgs(process.argv.slice(2));
  const scope = ['--binding', BINDING, '--remote', ...(flags.env ? ['--env', flags.env] : [])];
  const where = flags.env ? `the ${flags.env} Worker` : 'PRODUCTION';

  const { uids, skipped } = readUids(readFileSync(flags.file, 'utf8'));
  if (skipped.length) console.warn(`Skipped ${skipped.length} line(s) that are not uids: ${skipped.slice(0, 5).join(', ')}`);

  const listed = JSON.parse(wrangler(['kv', 'key', 'list', ...scope, '--prefix', PREFIX]) || '[]');
  const existing = new Set(listed.map((entry) => entry.name));
  const seededAt = new Date().toISOString();
  const entries = uids
    .filter((uid) => !existing.has(PREFIX + uid))
    .map((uid) => ({ key: PREFIX + uid, value: JSON.stringify({ firstSeen: null, seeded: seededAt }) }));

  console.log(`${uids.length} uid(s) in the file; ${uids.length - entries.length} already recorded on ${where}; ${entries.length} to seed.`);
  if (!flags.apply) {
    console.log('Dry run. Add --apply to write them.');
    return;
  }
  if (!entries.length) return;

  const dir = mkdtempSync(join(tmpdir(), 'seen-seed-'));
  try {
    const file = join(dir, 'entries.json');
    writeFileSync(file, JSON.stringify(entries));
    wrangler(['kv', 'bulk', 'put', file, ...scope]);
    console.log(`Seeded ${entries.length} account(s) on ${where}.`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
