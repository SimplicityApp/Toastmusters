import { useEffect, useState, useSyncExternalStore } from 'react';
import { useFlag } from './useFlag';

/**
 * Device-local memory of the last `new_look` answer. Plain localStorage, not
 * the shared storage helpers: this is a rendering hint for this device, never
 * something to sync.
 */
export const NEW_LOOK_LAST_KEY = 'toastmaster_new_look_last';

/**
 * Set when someone pressed "Revert to old look" on this device: today's panel
 * then draws even while `new_look` is on. Per device, like the answer above.
 */
export const NEW_LOOK_OPT_OUT_KEY = 'toastmaster_new_look_opt_out';

function readLastAnswer() {
  try {
    return localStorage.getItem(NEW_LOOK_LAST_KEY) === '1';
  } catch {
    return false;
  }
}

// What a refused write asked for, so the click still works until the app
// closes. Null while storage holds the answer.
let optOutFallback = null;
const optOutListeners = new Set();

function isOptedOut() {
  if (optOutFallback !== null) return optOutFallback;
  try {
    return localStorage.getItem(NEW_LOOK_OPT_OUT_KEY) === '1';
  } catch {
    return false;
  }
}

function subscribeOptOut(listener) {
  optOutListeners.add(listener);
  return () => optOutListeners.delete(listener);
}

/**
 * Keep today's panel on this device (`true`, "Revert to old look") or go back
 * to following `new_look` (`false`). Every useNewLook redraws at once.
 *
 * @param {boolean} optOut
 */
export function setNewLookOptOut(optOut) {
  try {
    if (optOut) localStorage.setItem(NEW_LOOK_OPT_OUT_KEY, '1');
    else localStorage.removeItem(NEW_LOOK_OPT_OUT_KEY);
    optOutFallback = null;
  } catch {
    optOutFallback = optOut;
  }
  optOutListeners.forEach((listener) => listener());
}

/** Whether this device chose the old look. Live. */
export function useNewLookOptOut() {
  return useSyncExternalStore(subscribeOptOut, isOptedOut, isOptedOut);
}

/**
 * Whether to draw the redesigned panel (design B).
 *
 * Flags arrive with the session response, a moment after the first paint. Until
 * then this answers what the server said last time on this device, so someone
 * on the new look does not see the old panel flash up at every open. A device
 * that has never had an answer starts on today's panel, and so does one that
 * chose "Revert to old look", whatever the flag says.
 *
 * @returns {boolean}
 */
export function useNewLook() {
  const { enabled, known } = useFlag('new_look');
  const [lastAnswer] = useState(readLastAnswer);
  const optedOut = useNewLookOptOut();

  useEffect(() => {
    if (!known) return;
    try {
      localStorage.setItem(NEW_LOOK_LAST_KEY, enabled ? '1' : '0');
    } catch {
      // Storage refused: the next open starts on today's panel until flags land.
    }
  }, [known, enabled]);

  if (optedOut) return false;
  return known ? enabled : lastAnswer;
}
