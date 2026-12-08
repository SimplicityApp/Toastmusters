import { useEffect, useState, useSyncExternalStore } from 'react';
import { areFlagsKnown, getFlags } from '@toastmaster-timer/shared';
import { useFlag } from './useFlag';

/**
 * When design B becomes everyone's panel, as the banners announce it. Until
 * then today's panel is the default and design B is opt-in.
 */
export const NEW_LOOK_FOR_EVERYONE_ON = 'January 30';

/**
 * Device-local memory of the last answer (design B or not, for this device's
 * choice and the flag). Plain localStorage, not the shared
 * storage helpers: this is a rendering hint for this device, never something
 * to sync.
 */
export const NEW_LOOK_LAST_KEY = 'toastmaster_new_look_last';

/**
 * What this device chose: "new" after "Try the new look" or "Use the new look"
 * (today's panel, while `new_look` is on), "old" after "Revert to old look" or
 * "Back to the old look". Absent: today's panel. Per device, like the answer
 * above.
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
 * "old" (Revert to old look, Back to the old look), or null for no choice.
 * Every useNewLook redraws at once.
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
 * Whether design B is the panel on screen right now, outside React (the FINISH
 * handler counts a speech towards the new look's question with it). The same
 * answer as useNewLook: before flags land, what this device answered last.
 *
 * @returns {boolean}
 */
export function isNewLookDrawn() {
  if (readChoice() !== 'new') return false;
  return areFlagsKnown() ? getFlags().new_look === true : readLastAnswer();
}

/**
 * Whether to draw the redesigned panel (design B): only on a device that chose
 * it ("Try the new look") while `new_look` is on. Today's panel stays the
 * default for everyone, flag or not, until design B becomes everyone's panel
 * on NEW_LOOK_FOR_EVERYONE_ON; `new_look` decides who is offered the try, and
 * turning it off sends every device that tried design B back.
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
  const [lastAnswer] = useState(readLastAnswer);
  const choice = useNewLookChoice();
  const answer = enabled && choice === 'new';

  useEffect(() => {
    if (!known) return;
    try {
      localStorage.setItem(NEW_LOOK_LAST_KEY, answer ? '1' : '0');
    } catch {
      // Storage refused: the next open starts on today's panel until flags land.
    }
  }, [known, answer]);

  if (choice !== 'new') return false;
  return known ? answer : lastAnswer;
}
