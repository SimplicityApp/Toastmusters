// Oracle for #244, AC-1: the list of KV key prefixes and docs/DATA.md agree, both ways.
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

/** The module, or {} while it does not exist yet, so each test fails on its own assertion. */
async function load(file) {
  return existsSync(join(here, file)) ? import(`./${file}`) : {};
}
const { KV_PREFIXES, prefixOf } = await load('kv-keys.mjs');

/**
 * The prefixes docs/DATA.md documents: the first cell of each table row in its level-2
 * "KV" section, written as one backticked prefix ending in a colon (| `club-member:` | …).
 */
function documentedPrefixes() {
  const path = join(root, 'docs', 'DATA.md');
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, 'utf8').split('\n');
  const start = lines.findIndex((line) => /^##\s+.*\bKV\b/.test(line));
  if (start === -1) return [];
  const section = [];
  for (const line of lines.slice(start + 1)) {
    if (/^##\s/.test(line)) break;
    section.push(line);
  }
  return section
    .map((line) => line.match(/^\|\s*`([^`]+:)`\s*\|/)?.[1])
    .filter(Boolean);
}

// Every prefix the Worker writes to PROFILES today (worker/*.js, 2026-12-29).
const WORKER_PREFIXES = [
  'profile:zoom:', 'contact:zoom:', 'move:zoom:', 'seen:zoom:', 'optin:zoom:', 'optout:zoom:', 'maillog:zoom:',
  'entitlement:zoom:', 'grant:zoom:', 'stripe:customer:', 'stripe:customer-by-uid:zoom:', 'stripe:event:',
  'club:', 'club-by-code:', 'club-by-customer:', 'club-by-email:', 'club-pending:', 'club-creating:', 'club-member:',
  'club-of:zoom:', 'club-presets:', 'club-cards:', 'club-poll-template:', 'club-magic:', 'auth-handoff:', 'agenda-ai:',
  'meeting:', 'speech:', 'poll:', 'report-share:', 'report-share-by-meeting:', 'poll-by-mid:', 'zoom-poll-by-meeting:',
  'zoom-polls-of:',
];

describe('kv-keys', () => {
  it('lists every prefix the Worker writes, once each', () => {
    expect(Array.isArray(KV_PREFIXES)).toBe(true);
    const prefixes = KV_PREFIXES.map((entry) => entry.prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const prefix of WORKER_PREFIXES) expect(prefixes).toContain(prefix);
  });

  it('says for each prefix what it is for, where the truth is, how long it is kept, what deletes it, and whether it is backed up', () => {
    expect(KV_PREFIXES?.length).toBeGreaterThan(0);
    for (const entry of KV_PREFIXES) {
      for (const field of ['purpose', 'sourceOfTruth', 'kept', 'deletedBy']) {
        expect(typeof entry[field], `${entry.prefix} ${field}`).toBe('string');
        expect(entry[field].trim(), `${entry.prefix} ${field}`).not.toBe('');
      }
      expect(typeof entry.backup, `${entry.prefix} backup`).toBe('boolean');
    }
  });

  it('leaves out of backups only the keys that live two days or less', () => {
    for (const key of [
      'auth-handoff:abc',
      'club-magic:abc',
      'club-creating:cus_1',
      'agenda-ai:u1:2026-12-29',
      'poll-by-mid:abc',
      'zoom-poll-by-meeting:123',
      'zoom-polls-of:u1',
    ]) {
      expect(prefixOf(key)?.backup, key).toBe(false);
    }
    for (const key of [
      'profile:zoom:u1', 'contact:zoom:u1', 'move:zoom:u1', 'seen:zoom:u1', 'entitlement:zoom:u1', 'grant:zoom:u1',
      'stripe:customer:cus_1', 'stripe:customer-by-uid:zoom:u1', 'club:c1', 'club-member:c1:zoom:u1', 'club-of:zoom:u1',
      'club-pending:cus_1', 'meeting:c1:m1', 'speech:c1:m1:s1',
    ]) {
      expect(prefixOf(key)?.backup, key).toBe(true);
    }
  });

  it('matches a key to its longest prefix, and an unknown key to none', () => {
    expect(prefixOf('club-member:c1:zoom:u1')?.prefix).toBe('club-member:');
    expect(prefixOf('club:c1')?.prefix).toBe('club:');
    expect(prefixOf('stripe:customer-by-uid:zoom:u1')?.prefix).toBe('stripe:customer-by-uid:zoom:');
    expect(prefixOf('stripe:customer:cus_1')?.prefix).toBe('stripe:customer:');
    expect(prefixOf('report-share-by-meeting:c1:m1')?.prefix).toBe('report-share-by-meeting:');
    expect(prefixOf('mystery:1')).toBeNull();
  });

  it('has a row in docs/DATA.md for every prefix, and no row for a prefix it does not list', () => {
    const listed = (KV_PREFIXES ?? []).map((entry) => entry.prefix).sort();
    const documented = documentedPrefixes().sort();
    expect(documented.length).toBeGreaterThan(0);
    expect(documented).toEqual(listed);
  });
});
