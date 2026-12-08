import { useEffect, useRef } from 'react';
import { useTimerTick } from '../context/TimerContext';
import { isFreshDevice } from '../utils/firstOpen';
import { getSessionToken, resolveZoomIdentity } from '../utils/zoomIdentity';
import { setUserProperties } from '../utils/posthog';
import { GUIDE_WELCOME_CLOSED_KEY } from '../components/GuideWelcome';

/** Device-local: the tour already started by itself here, so it never will again. */
export const FIRST_OPEN_ENDPOINT = '/api/zoom/first-open';

// The answer only decides whether a tour starts; past this it is not worth
// starting one, so the request is dropped and nothing happens.
const ASK_TIMEOUT_MS = 5000;

/**
 * Whether the Worker has never seen this Zoom account (worker/seen.js). One
 * request, after the session has answered, and only ever on a device's first
 * open: sign-in never waits on it. Any failure answers no.
 *
 * @param {string} token - the session token, which carries the uid
 * @returns {Promise<boolean>}
 */
export async function askNewAccount(token) {
  if (!token) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ASK_TIMEOUT_MS);
  try {
    const response = await fetch(FIRST_OPEN_ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.newAccount === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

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
 * has never seen this Zoom account (askNewAccount, worker/seen.js), for a
 * signed-in user who is not a guest (a guest gets Zoom's "Approve" modal at
 * open instead), and not while a speech is being timed. Anyone else keeps the
 * tour in the banner and the menu. Every doubt answers "don't".
 *
 * Costs nothing on any later open: a device that has opened the app before
 * makes no request at all. On a first open the one request goes out after the
 * session has answered and never holds anything up.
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
      .then(async (session) => {
        if (cancelled || !session?.identified || session.isGuest) return;
        const isNew = await askNewAccount(session.token ?? getSessionToken());
        if (!isNew || cancelled || runningRef.current || readStarted()) return;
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
