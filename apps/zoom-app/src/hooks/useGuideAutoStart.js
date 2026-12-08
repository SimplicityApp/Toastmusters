import { useEffect, useRef } from 'react';
import { useTimerTick } from '../context/TimerContext';
import { isFreshDevice } from '../utils/firstOpen';
import { resolveZoomIdentity } from '../utils/zoomIdentity';
import { setUserProperties } from '../utils/posthog';
import { GUIDE_WELCOME_CLOSED_KEY } from '../components/GuideWelcome';

/** Device-local: the tour already started by itself here, so it never will again. */
export const GUIDE_AUTO_STARTED_KEY = 'toastmaster_guide_auto_started';

function readStarted() {
  try {
    return localStorage.getItem(GUIDE_AUTO_STARTED_KEY) !== null;
  } catch {
    // Unreadable storage is not a reason to start a tour.
    return true;
  }
}

function markStarted() {
  try {
    localStorage.setItem(GUIDE_AUTO_STARTED_KEY, String(Date.now()));
    // The "New here?" note would only offer the same tour again.
    localStorage.setItem(GUIDE_WELCOME_CLOSED_KEY, '1');
  } catch {
    // Storage refused: the next open is not fresh anyway (utils/firstOpen.js).
  }
}

/**
 * Starts the guided tour by itself for someone new, once: only when this is
 * the app's first open on this device (utils/firstOpen.js) **and** the Worker
 * has never seen this Zoom account (`newAccount`, worker/seen.js), for a
 * signed-in user who is not a guest (a guest gets Zoom's "Approve" modal at
 * open instead), and not while a speech is being timed. Anyone else keeps the
 * tour in the banner and the menu. Every doubt answers "don't".
 *
 * PostHog: the tour's own `guide_opened` with `source: 'auto'`, and the person
 * property `first_open_auto_tour: true`.
 *
 * @param {() => void} onStart - starts the tour (the shell's startTour('auto'))
 */
export function useGuideAutoStart(onStart) {
  const { isRunning } = useTimerTick();
  const runningRef = useRef(isRunning);
  runningRef.current = isRunning;
  const startRef = useRef(onStart);
  startRef.current = onStart;

  useEffect(() => {
    if (!isFreshDevice() || readStarted()) return undefined;
    let cancelled = false;
    resolveZoomIdentity()
      .then((session) => {
        if (cancelled || runningRef.current || readStarted()) return;
        if (!session?.identified || session.isGuest || session.newAccount !== true) return;
        markStarted();
        setUserProperties({ first_open_auto_tour: true });
        startRef.current();
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
}
