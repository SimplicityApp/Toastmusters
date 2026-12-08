/**
 * Whether this is the first time the app opens on this device: the device
 * half of "is this someone new?" (the account half is the Worker's
 * `newAccount`, worker/seen.js). The guided tour starts by itself only when
 * both say new (App.jsx).
 *
 * Read once, when this module is evaluated. main.jsx imports it before
 * anything else, so it runs before PostHog's init and before any other module
 * writes storage: an app that has opened here before has left a
 * `toastmaster_*` key (every open writes `toastmaster_new_look_last` once the
 * flags land) or PostHog's own `ph_*` key. A device whose storage was cleared,
 * or a new computer, reads as fresh; the account check covers that.
 *
 * Storage that cannot be read answers "not fresh", so the tour never starts by
 * itself on a guess.
 */

/** Written on the first open, so the next one is never fresh. */
export const FIRST_OPEN_KEY = 'toastmaster_first_open_at';

const PREFIXES = ['toastmaster_', 'ph_'];

/**
 * @param {Storage} [storage]
 * @returns {boolean} true when storage holds nothing this app or PostHog wrote
 */
export function readFreshDevice(storage = globalThis.localStorage) {
  try {
    if (!storage) return false;
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key && PREFIXES.some((prefix) => key.startsWith(prefix))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function markFirstOpen(storage = globalThis.localStorage) {
  try {
    if (!storage.getItem(FIRST_OPEN_KEY)) storage.setItem(FIRST_OPEN_KEY, String(Date.now()));
  } catch {
    // Storage refused: the next open finds other keys, or reads as fresh again.
  }
}

let fresh = readFreshDevice();
markFirstOpen();

/** Whether this load is the app's first on this device. */
export function isFreshDevice() {
  return fresh;
}

/** Tests: read storage again, as a new page load would. */
export function resetFirstOpenForTests() {
  fresh = readFreshDevice();
  markFirstOpen();
}
