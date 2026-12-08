/**
 * Has this Zoom account opened the timer before? The account half of "is this
 * someone new?"; the device half is apps/zoom-app/src/utils/firstOpen.js. The
 * guided tour starts by itself only when both say new.
 *
 * One record per account, in PROFILES:
 *   seen:zoom:<uid>  →  { firstSeen }
 * written on the account's first session and never changed. The accounts
 * PostHog had seen before this record existed were seeded once
 * (scripts/seed-seen-accounts.mjs), so they count as known from day one.
 */

export const seenKey = (uid) => `seen:zoom:${uid}`;

/**
 * Whether this is the account's first session, recording it if so. One KV
 * read; the write, only for a new account, goes through `ctx.waitUntil` when
 * there is one so the session response does not wait for it.
 *
 * Fails closed: no store, no uid or a KV error answers false, so nobody is
 * treated as new on a guess.
 *
 * @param {Object} env - Worker env (PROFILES)
 * @param {string} uid - from a decrypted app context, never from the body
 * @param {{waitUntil?: (p: Promise<unknown>) => void}} [ctx]
 * @param {number} [now]
 * @returns {Promise<boolean>}
 */
export async function markSeen(env, uid, ctx, now = Date.now()) {
  const store = env?.PROFILES;
  if (!store || !uid) return false;
  let existing;
  try {
    existing = await store.get(seenKey(uid));
  } catch (error) {
    console.error('Failed to read seen for', uid, error?.message || error);
    return false;
  }
  if (existing !== null) return false;

  const write = Promise.resolve()
    .then(() => store.put(seenKey(uid), JSON.stringify({ firstSeen: now })))
    .catch((error) => console.error('Failed to record seen for', uid, error?.message || error));
  if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(write);
  else await write;
  return true;
}
