import { useEffect, useState, useSyncExternalStore } from 'react';
import { useFlag } from './useFlag';

/**
 * Device-local memory of the last answer the flags gave (design B or not, the
 * device's "Try the new look" included). Plain localStorage, not the shared
 * storage helpers: this is a rendering hint for this device, never something
 * to sync.
 */
export const NEW_LOOK_LAST_KEY = 'toastmaster_new_look_last';

/**
 * What this device chose, whatever the flags say: "new" after "Try the new
 * look" (today's panel, while `new_look_try` is on) or "Use the new look",
 * "old" after "Revert to old look". Absent: follow the flags. Per device, like
 * the answer above.
 */
export const NEW_LOOK_CHOICE_KEY = 'toastmaster_new_look_choice';

const CHOICES = ['new', 'old'];

function readLastAnswer() {
  try {
    return localStorage.getItem(NEW_LOOK_LAST_KEY) === '1';
  } catch {
    return false;
  }
}

// What a refused write asked for, so the click still works until the app
// closes. Undefined while storage holds the answer.
let choiceFallback;
const choiceListeners = new Set();

function readChoice() {
  if (choiceFallback !== undefined) return choiceFallback;
  try {
    const stored = localStorage.getItem(NEW_LOOK_CHOICE_KEY);
    return CHOICES.includes(stored) ? stored : null;
  } catch {
    return null;
  }
}

function subscribeChoice(listener) {
  choiceListeners.add(listener);
  return () => choiceListeners.delete(listener);
}

/**
 * Pick the look on this device: "new" (Try the new look, Use the new look),
 * "old" (Revert to old look), or null to follow the flags again. Every
 * useNewLook redraws at once.
 *
 * @param {'new' | 'old' | null} choice
 */
export function setNewLookChoice(choice) {
  const next = CHOICES.includes(choice) ? choice : null;
  try {
    if (next) localStorage.setItem(NEW_LOOK_CHOICE_KEY, next);
    else localStorage.removeItem(NEW_LOOK_CHOICE_KEY);
    choiceFallback = undefined;
  } catch {
    choiceFallback = next;
  }
  choiceListeners.forEach((listener) => listener());
}

/** This device's choice: 'new', 'old' or null. Live. */
export function useNewLookChoice() {
  return useSyncExternalStore(subscribeChoice, readChoice, readChoice);
}

/**
 * Whether to draw the redesigned panel (design B): where `new_look` is on, or
 * where this device chose to try it while `new_look_try` is on. Turning
 * `new_look_try` off sends every device that only tried it back to today's
 * panel; "Revert to old look" keeps today's panel whatever the flags say.
 *
 * Flags arrive with the session response, a moment after the first paint. Until
 * then this answers what it answered last time on this device, so someone on
 * the new look does not see the old panel flash up at every open. A device
 * that has never had an answer starts on today's panel.
 *
 * @returns {boolean}
 */
export function useNewLook() {
  const { enabled, known } = useFlag('new_look');
  const { enabled: tryOn } = useFlag('new_look_try');
  const [lastAnswer] = useState(readLastAnswer);
  const choice = useNewLookChoice();
  const answer = enabled || (choice === 'new' && tryOn);

  useEffect(() => {
    if (!known) return;
    try {
      localStorage.setItem(NEW_LOOK_LAST_KEY, answer ? '1' : '0');
    } catch {
      // Storage refused: the next open starts on today's panel until flags land.
    }
  }, [known, answer]);

  if (choice === 'old') return false;
  return known ? answer : lastAnswer;
}
