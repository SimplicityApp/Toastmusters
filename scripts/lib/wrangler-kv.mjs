/**
 * The PROFILES namespace through the wrangler CLI, for scripts run by hand.
 *
 * `--remote` always: without it wrangler reads and writes its local simulated
 * store, and the script would see no contacts and log nothing for real.
 * Reads and writes go in bulk (`kv bulk get` / `kv bulk put`, 100 keys a
 * call), not one subprocess per key. The files wrangler reads them from are
 * private to this user and deleted straight after.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BINDING = 'PROFILES';
const CHUNK = 100;

/**
 * @param {{env: 'production'|'dev', run?: typeof spawnSync}} options
 */
export function wranglerKv({ env, run = spawnSync }) {
  if (env !== 'production' && env !== 'dev') throw new Error(`Unknown environment: ${env}`);
  const scope = ['--binding', BINDING, '--remote', ...(env === 'dev' ? ['--env', 'dev'] : [])];

  function wrangler(args) {
    const result = run('npx', ['wrangler', ...args, ...scope], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0) {
      throw new Error(`wrangler ${args[0]} ${args[1]} ${args[2] ?? ''} failed (${result.status}): ${(result.stderr || '').trim().slice(-500)}`);
    }
    return result.stdout ?? '';
  }

  function withTempFile(contents, use) {
    const dir = mkdtempSync(join(tmpdir(), 'announce-kv-'));
    const file = join(dir, 'batch.json');
    try {
      writeFileSync(file, contents, { mode: 0o600 });
      return use(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // `kv bulk get --remote` answers { key: "value" } (seen on production,
  // 2026-12-17), with null for a missing key. Some wrangler versions wrap each
  // value as { value, metadata }; read either.
  const valueOf = (entry) => {
    if (entry && typeof entry === 'object' && 'value' in entry) return entry.value ?? null;
    return entry ?? null;
  };

  return {
    /** Every key name under the prefix (wrangler follows the cursor). */
    async listKeys(prefix) {
      const parsed = JSON.parse(wrangler(['kv', 'key', 'list', '--prefix', prefix]) || '[]');
      return parsed.map((entry) => entry.name);
    },

    /** Values by key; a missing key maps to null. */
    async getMany(keys) {
      const values = new Map();
      for (let i = 0; i < keys.length; i += CHUNK) {
        const chunk = keys.slice(i, i + CHUNK);
        const out = withTempFile(JSON.stringify(chunk), (file) => wrangler(['kv', 'bulk', 'get', file]));
        const parsed = JSON.parse(out || '{}');
        for (const key of chunk) values.set(key, valueOf(parsed[key]));
      }
      return values;
    },

    /** Write string values, 100 at a time. */
    async putMany(entries) {
      for (let i = 0; i < entries.length; i += CHUNK) {
        const chunk = entries.slice(i, i + CHUNK).map(({ key, value }) => ({ key, value }));
        withTempFile(JSON.stringify(chunk), (file) => wrangler(['kv', 'bulk', 'put', file]));
      }
    },
  };
}

/**
 * The deployment's main site, read from wrangler.jsonc so the unsubscribe
 * links point where the Worker that checks them runs. Whole-line comments
 * only, as worker/flags.test.js reads the same file.
 */
export function rootOrigin(env, path) {
  const config = JSON.parse(readFileSync(path, 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  const vars = env === 'dev' ? config.env?.dev?.vars : config.vars;
  if (!vars?.ROOT_ORIGIN) throw new Error(`No ROOT_ORIGIN for ${env} in ${path}`);
  return vars.ROOT_ORIGIN;
}
