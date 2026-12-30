/**
 * The PROFILES namespace through the wrangler CLI, for scripts run by hand.
 *
 * `--remote` always: without it wrangler reads and writes its local simulated
 * store, and the script would see no contacts and log nothing for real.
 * Reads and writes go in bulk (`kv bulk get` / `kv bulk put`, 100 keys a
 * call), not one subprocess per key. The files wrangler reads them from are
 * private to this user and deleted straight after.
 *
 * Speed: each wrangler call is a new process, and most of its time is
 * starting up. So the repository's own wrangler runs straight under this node
 * (about 0.6 s to start, against 2.4 s through npx), and reads that don't
 * depend on each other run at the same time.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BINDING = 'PROFILES';
const CHUNK = 100;
// Bulk reads in flight at once: enough to overlap the start-up, few enough to
// stay well inside Cloudflare's API rate limit.
const PARALLEL = 4;

const LOCAL_WRANGLER = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'node_modules', 'wrangler', 'bin', 'wrangler.js');

/** How to start wrangler: the installed one under this node, else npx. */
export function wranglerCommand(localPath = LOCAL_WRANGLER) {
  if (existsSync(localPath)) return { cmd: process.execPath, prefix: [localPath], options: {} };
  return { cmd: 'npx', prefix: ['wrangler'], options: { shell: process.platform === 'win32' } };
}

/** spawn, as a promise of { status, stdout, stderr }. */
export function runProcess(cmd, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
    const out = [];
    const err = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    child.on('error', reject);
    child.on('close', (status) =>
      resolvePromise({ status, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })
    );
  });
}

/** Map with at most `limit` calls of `fn` running at once, results in order. */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * @param {Object} options
 * @param {'production'|'dev'} options.env
 * @param {typeof runProcess} [options.run] - may also answer synchronously
 * @param {{cmd: string, prefix: string[], options: Object}} [options.command]
 */
export function wranglerKv({ env, run = runProcess, command = wranglerCommand() }) {
  if (env !== 'production' && env !== 'dev') throw new Error(`Unknown environment: ${env}`);
  const scope = ['--binding', BINDING, '--remote', ...(env === 'dev' ? ['--env', 'dev'] : [])];

  async function wrangler(args) {
    const result = await run(command.cmd, [...command.prefix, ...args, ...scope], command.options);
    if (result.status !== 0) {
      throw new Error(`wrangler ${args[0]} ${args[1]} ${args[2] ?? ''} failed (${result.status}): ${(result.stderr || '').trim().slice(-500)}`);
    }
    return result.stdout ?? '';
  }

  async function withTempFile(contents, use) {
    const dir = mkdtempSync(join(tmpdir(), 'announce-kv-'));
    const file = join(dir, 'batch.json');
    try {
      writeFileSync(file, contents, { mode: 0o600 });
      return await use(file);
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
      return (await this.listEntries(prefix)).map((entry) => entry.name);
    },

    /**
     * Every key under the prefix, or every key at all, as `kv key list` prints
     * it: { name, expiration?, metadata? }. `kv bulk get` returns values only,
     * so this is the one place a key's expiry and metadata can be read.
     */
    async listEntries(prefix) {
      const args = ['kv', 'key', 'list', ...(prefix ? ['--prefix', prefix] : [])];
      return JSON.parse((await wrangler(args)) || '[]');
    },

    /** Values by key; a missing key maps to null. Chunks are read side by side. */
    async getMany(keys) {
      const chunks = [];
      for (let i = 0; i < keys.length; i += CHUNK) chunks.push(keys.slice(i, i + CHUNK));
      const answers = await mapLimit(chunks, PARALLEL, (chunk) =>
        withTempFile(JSON.stringify(chunk), (file) => wrangler(['kv', 'bulk', 'get', file]))
      );
      const values = new Map();
      chunks.forEach((chunk, i) => {
        const parsed = JSON.parse(answers[i] || '{}');
        for (const key of chunk) values.set(key, valueOf(parsed[key]));
      });
      return values;
    },

    /**
     * Write string values, 100 at a time, one call after another. An entry's
     * expiration (seconds since the epoch) and metadata go with it when set.
     */
    async putMany(entries) {
      for (let i = 0; i < entries.length; i += CHUNK) {
        const chunk = entries.slice(i, i + CHUNK).map(({ key, value, expiration, metadata }) => ({
          key,
          value,
          ...(expiration != null ? { expiration } : {}),
          ...(metadata != null ? { metadata } : {}),
        }));
        await withTempFile(JSON.stringify(chunk), (file) => wrangler(['kv', 'bulk', 'put', file]));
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
