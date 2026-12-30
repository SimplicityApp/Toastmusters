/**
 * One read of the whole PROFILES namespace, for `npm run data` (#244): every
 * key with its value, expiry and metadata, except the short-lived ones
 * kv-keys.mjs leaves out of backups. `backup` writes it to a file; `find` and
 * `reconcile` read it in memory.
 *
 * A key with an unknown prefix is kept and reported. A listed key whose value
 * comes back empty stops the read, naming the key, unless it has expired since
 * it was listed: a backup with a hole in it would look whole.
 */

import { prefixOf } from './kv-keys.mjs';

/**
 * @param {{listEntries: Function, getMany: Function}} kv - wranglerKv, or a stand-in
 * @param {{now?: number}} [options]
 * @returns {Promise<{takenAt: number, entries: Array<{key: string, value: string,
 *   expiration: number|null, metadata: Object|null}>, unknown: string[]}>}
 */
export async function readSnapshot(kv, { now } = {}) {
  const takenAt = now ?? Date.now();
  const listed = (await kv.listEntries()).filter((entry) => prefixOf(entry.name)?.backup !== false);
  const values = await kv.getMany(listed.map((entry) => entry.name));
  const readAt = now ?? Date.now();

  const entries = [];
  for (const { name, expiration = null, metadata = null } of listed) {
    const value = values.get(name) ?? null;
    if (value === null) {
      if (expiration && expiration * 1000 <= readAt) continue;
      throw new Error(`Could not read ${name}, which has not expired; try again.`);
    }
    entries.push({ key: name, value, expiration, metadata });
  }
  const unknown = entries.filter((entry) => !prefixOf(entry.key)).map((entry) => entry.key);
  return { takenAt, entries, unknown };
}
