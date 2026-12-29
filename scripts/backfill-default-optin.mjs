#!/usr/bin/env node
/**
 * One-off: store the default email yes for the contacts who were stored before
 * email became on-by-default (owner, 2026-12-29). A dry run unless --write is
 * given.
 *
 *   node scripts/backfill-default-optin.mjs --env production
 *   node scripts/backfill-default-optin.mjs --env production --write
 *
 * Writes optin:zoom:<uid> = { optedInAt, wording: "2026-12-default", default: true }
 * for every contact with a usable address and neither a yes nor an opt-out,
 * never over an existing record. Release the privacy policy change first: it
 * must already say these emails are on unless turned off.
 */

import { createInterface } from 'node:readline/promises';
import { loadAudience } from './lib/announce.mjs';
import { planDefaultOptIns } from './lib/default-optin.mjs';
import { wranglerKv } from './lib/wrangler-kv.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const env = args[args.indexOf('--env') + 1];
if (env !== 'production' && env !== 'dev') {
  console.error('Usage: node scripts/backfill-default-optin.mjs --env production|dev [--write]');
  process.exit(1);
}

const store = wranglerKv({ env });
const { writes, counts } = planDefaultOptIns(await loadAudience(store), Date.now());
console.log(`Contacts:              ${counts.contacts}`);
console.log(`  no usable address:   ${counts.noAddress}`);
console.log(`  opted out:           ${counts.optedOut}`);
console.log(`  already have a yes:  ${counts.alreadyYes}`);
console.log(`To write a default yes: ${counts.toWrite}`);

if (!flag('write')) {
  console.log('Dry run: nothing written. Add --write to store them.');
} else if (writes.length > 0) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const typed = (await rl.question(`Type ${writes.length} to write them to ${env}: `)).trim();
  rl.close();
  if (typed !== String(writes.length)) {
    console.error('Not the same number: nothing written.');
    process.exit(1);
  }
  await store.putMany(writes);
  console.log(`Wrote ${writes.length} default yes records to ${env}.`);
}
