import { useEffect, useRef } from 'react';
import { useTimerTick } from '../context/TimerContext';
import { useEntitlement } from './useEntitlement';
import { isFreshDevice } from '../utils/firstOpen';

/** Device-local: the Pro tour already started by itself here, so it never will again. */
export const PRO_TOUR_STARTED_KEY = 'toastmaster_pro_tour_started';

// A moment after the plan is known, so the panel has settled (and the first
// tour, on a device that gets one, has had its chance) before this one starts.
export const PRO_TOUR_DELAY_MS = 2000;
// How often to look again while something is in the way (a speech running, a
// sheet or dialog open, the other tour).
const RETRY_MS = 1500;

function readStarted() {
  try {
    return Boolean(localStorage.getItem(PRO_TOUR_STARTED_KEY));
  } catch {
    // Unreadable storage: never start, rather than start at every open.
    return true;
  }
}

function markStarted() {
  try {
    localStorage.setItem(PRO_TOUR_STARTED_KEY, String(Date.now()));
  } catch {
    // Storage refused: it may start again next time, which beats never.
  }
}

/** A sheet, a dialog or the other tour is on screen: not the moment. */
function somethingOpen() {
  return Boolean(document.querySelector('[role="dialog"], [role="alertdialog"], [data-testid="guide-tour-layer"]'));
}

/**
 * Start the Pro tour once, by itself, on a device that has Pro: right after
 * someone gets it, and the first time a device that already had it opens this
 * version. Never on a device's very first open (the panel's own tour may start
 * then; the Pro tour waits for the next open), never mid-speech, and never over
 * a sheet or a dialog (the Pro sheet's "Thank you" after checkout among them):
 * it waits until they are gone. Remembered per device when it starts.
 *
 * @param {() => void} onStart
 * @param {boolean} busy - not now: a tour is running in this panel, or another
 *   tab than the timer's is open
 */
export function useProTourAutoStart(onStart, busy) {
  const { isPro, known } = useEntitlement();
  const { isRunning } = useTimerTick();
  const startRef = useRef(onStart);
  startRef.current = onStart;
  const blockedRef = useRef(false);
  blockedRef.current = busy || isRunning;

  useEffect(() => {
    if (!known || !isPro || isFreshDevice() || readStarted()) return undefined;
    let timer = null;
    const attempt = () => {
      if (readStarted()) return;
      if (blockedRef.current || somethingOpen()) {
        timer = setTimeout(attempt, RETRY_MS);
        return;
      }
      markStarted();
      startRef.current();
    };
    timer = setTimeout(attempt, PRO_TOUR_DELAY_MS);
    return () => clearTimeout(timer);
  }, [known, isPro]);
}
