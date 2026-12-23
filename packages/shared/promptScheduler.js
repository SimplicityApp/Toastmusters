import { notifyLocalWrite } from './storageEvents.js';
/**
 * Decides when to interrupt a user with an occasional in-app prompt (the club
 * question, the Zoom review ask) and remembers what they already answered.
 *
 * All state lives in one localStorage key so a user who answers in the browser
 * timer is not asked again there, and the Zoom app keeps its own copy. Pure
 * functions take `now` so the cadence can be tested without faking clocks.
 */

const STORAGE_KEY = 'toastmaster_prompts';
// The new look's two questions, and the usage they wait for, on this device
// only. Not in profileMerge's SYNCED_KEYS, as `toastmaster_prompts` is: the
// look is chosen per device, so "two days on it" and "the second switch back"
// are this device's, and another device's write (or an older build that does
// not know these fields) must never add to them or wipe them.
const DEVICE_KEY = 'toastmaster_new_look_prompts';

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** This device's calendar day for a time: 'YYYY-MM-DD', local time. */
function localDay(now) {
  const date = new Date(now);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const CLUB_PROMPT = 'club';
export const REVIEW_PROMPT = 'review';
// The one-time "Pro is here" announcement. Opt-in: an app enables it only while
// the `pro` flag is on and the device is not already Pro (see DEFAULT_PROMPTS).
export const PRO_LAUNCH_PROMPT = 'pro_launch';
// "How do you like the new look?": once, on design B, after the device has
// used it on NEW_LOOK_FEEDBACK_DAYS days with NEW_LOOK_FEEDBACK_SPEECHES
// speeches finished in it. The app enables it only while design B is drawn.
export const NEW_LOOK_PROMPT = 'new_look';
// "What made you switch back?": once, from the second time a device goes back
// from the new look to the old one (the first is often a quick look around).
// The app enables it only on today's panel, where the switch lands.
export const NEW_LOOK_REVERT_PROMPT = 'new_look_revert';

// "Email me about new features?": the app enables it only while the Worker says
// this Zoom account has not answered yet (worker/email-updates.js), so an answer
// on one device ends the ask on all of them.
export const EMAIL_PROMPT = 'email_updates';

/** The prompts kept in DEVICE_KEY rather than in the synced state. */
const DEVICE_PROMPTS = [NEW_LOOK_PROMPT, NEW_LOOK_REVERT_PROMPT];

/** "A while" on the new look: days it was used, and speeches finished in it. */
export const NEW_LOOK_FEEDBACK_DAYS = 2;
export const NEW_LOOK_FEEDBACK_SPEECHES = 3;
/** The switch back that brings the "What made you switch back?" question. */
export const NEW_LOOK_REVERTS_BEFORE_ASK = 2;
// Enough days to decide "two different days"; older ones are dropped.
const MAX_NEW_LOOK_DAYS = 7;

/**
 * Cadence per prompt. The thresholds are deliberately conservative: a prompt
 * that shows up before the app has proved useful gets dismissed, and a
 * dismissed prompt is a wasted ask.
 *
 * - firstAskAfterSpeeches: speeches timed before the very first ask
 * - speechesBetweenAsks:   extra speeches needed before asking again
 * - daysBetweenAsks:       days that must also pass before asking again
 * - maxAsks:               hard stop, so a silent user is never nagged forever
 */
export const PROMPT_RULES = {
  [CLUB_PROMPT]: {
    firstAskAfterSpeeches: 3,
    speechesBetweenAsks: 5,
    daysBetweenAsks: 14,
    maxAsks: 3,
  },
  [REVIEW_PROMPT]: {
    firstAskAfterSpeeches: 10,
    speechesBetweenAsks: 15,
    daysBetweenAsks: 30,
    maxAsks: 3,
  },
  // Two asks a month apart. Yes and No thanks both end it; only closing the
  // dialog leaves the second ask open.
  [EMAIL_PROMPT]: {
    firstAskAfterSpeeches: 3,
    speechesBetweenAsks: 5,
    daysBetweenAsks: 30,
    maxAsks: 2,
  },
  // An announcement, not a question: shown once, after the first speech the
  // device finishes while it is eligible, and never again.
  [PRO_LAUNCH_PROMPT]: {
    firstAskAfterSpeeches: 1,
    speechesBetweenAsks: 0,
    daysBetweenAsks: 0,
    maxAsks: 1,
  },
  // Asked once, whatever the answer. Its own usage rule (days and speeches on
  // the new look) stands in for firstAskAfterSpeeches: see isPromptDue.
  [NEW_LOOK_PROMPT]: {
    firstAskAfterSpeeches: 0,
    speechesBetweenAsks: 0,
    daysBetweenAsks: 0,
    maxAsks: 1,
  },
  // Asked once, right after the second switch back, and not held by the
  // cooldown: it answers what the user just did, not a moment we picked.
  [NEW_LOOK_REVERT_PROMPT]: {
    firstAskAfterSpeeches: 0,
    speechesBetweenAsks: 0,
    daysBetweenAsks: 0,
    maxAsks: 1,
  },
};

// "What made you switch back?" answers a click the user just made, so it goes
// first. The Pro announcement is time-bound news, and so is the new look's
// question while it is opt-in. Among the rest, the club question takes one line
// to answer, so it goes first; then the email question, then the review ask.
export const PROMPT_ORDER = [
  NEW_LOOK_REVERT_PROMPT,
  PRO_LAUNCH_PROMPT,
  NEW_LOOK_PROMPT,
  CLUB_PROMPT,
  EMAIL_PROMPT,
  REVIEW_PROMPT,
];

// What selectDuePrompt considers when the caller names no list: the prompts
// that need no gate. The Pro announcement and the email question are never in
// here; an app adds them while they apply.
export const DEFAULT_PROMPTS = [CLUB_PROMPT, REVIEW_PROMPT];

// How long the footer keeps its "New" badge after the announcement was shown.
export const PRO_LAUNCH_BADGE_DAYS = 28;

// Two prompts never land closer together than this, whichever prompts they are.
export const GLOBAL_COOLDOWN_DAYS = 3;

// Answered / declined are both terminal: the prompt is never shown again.
export const RESOLUTION_ANSWERED = 'answered';
export const RESOLUTION_DECLINED = 'declined';

/**
 * True only where VITE_ENABLE_DEBUG_PANEL is explicitly "true", so the calendar
 * gates are skipped: waiting 14 or 30 real days for a re-ask makes the cadence
 * impossible to test by hand. Usage thresholds, the per-prompt ask cap and
 * answered/declined all still apply.
 *
 * Deliberately not tied to `import.meta.env.DEV` — relaxing the cadence must be
 * opt-in, never a side effect of an env file going missing. For everyday testing
 * reach for the debug panel's prompt controls (forcePrompt / resetPromptState)
 * instead of this flag.
 *
 * @returns {boolean}
 */
export function isPromptDebugMode() {
  try {
    // Read the key directly: Vite only substitutes the literal
    // `import.meta.env.VITE_*` form, so `import.meta.env?.VITE_*` would compile
    // to a lookup on the stub env object and always be undefined in a build.
    // The try/catch covers plain-Node consumers, where import.meta.env is absent.
    return import.meta.env.VITE_ENABLE_DEBUG_PANEL === 'true';
  } catch {
    return false;
  }
}

function emptyPromptRecord() {
  return {
    asks: 0,
    lastAskAt: 0,
    lastAskAtSpeeches: 0,
    resolution: null,
  };
}

function emptyState() {
  return {
    speechesFinished: 0,
    lastPromptAt: 0,
    // Design B's own usage on this device (kept in DEVICE_KEY): the local days
    // ('YYYY-MM-DD') a speech was finished on it, and how many; and how often
    // the device went back from it.
    newLook: { days: [], speeches: 0, reverts: 0 },
    prompts: PROMPT_ORDER.reduce((acc, key) => {
      acc[key] = emptyPromptRecord();
      return acc;
    }, {}),
  };
}

/**
 * Fill in anything a stored payload is missing, so adding a prompt or a field
 * later cannot throw on an old browser's data.
 * @param {Object|null} stored - Raw parsed localStorage payload
 * @returns {Object} Complete prompt state
 */
function normalize(stored) {
  const state = emptyState();
  if (!stored || typeof stored !== 'object') return state;

  if (Number.isFinite(stored.speechesFinished)) {
    state.speechesFinished = stored.speechesFinished;
  }
  if (Number.isFinite(stored.lastPromptAt)) {
    state.lastPromptAt = stored.lastPromptAt;
  }
  PROMPT_ORDER.forEach((key) => {
    if (DEVICE_PROMPTS.includes(key)) return;
    readRecord(state.prompts[key], stored.prompts?.[key]);
  });

  return state;
}

/** Copy a stored prompt record's known fields onto `into`. */
function readRecord(into, record) {
  if (!record || typeof record !== 'object') return;
  if (Number.isFinite(record.asks)) into.asks = record.asks;
  if (Number.isFinite(record.lastAskAt)) into.lastAskAt = record.lastAskAt;
  if (Number.isFinite(record.lastAskAtSpeeches)) into.lastAskAtSpeeches = record.lastAskAtSpeeches;
  if (record.resolution === RESOLUTION_ANSWERED || record.resolution === RESOLUTION_DECLINED) {
    into.resolution = record.resolution;
  }
}

/** Lay this device's own part (DEVICE_KEY) over a normalized state. */
function readDevicePart(state, stored) {
  if (!stored || typeof stored !== 'object') return state;
  const newLook = stored.newLook;
  if (newLook && typeof newLook === 'object') {
    if (Array.isArray(newLook.days)) {
      state.newLook.days = [...new Set(newLook.days.filter((day) => typeof day === 'string' && DAY_RE.test(day)))].slice(
        -MAX_NEW_LOOK_DAYS
      );
    }
    if (Number.isFinite(newLook.speeches)) state.newLook.speeches = newLook.speeches;
    if (Number.isFinite(newLook.reverts)) state.newLook.reverts = newLook.reverts;
  }
  DEVICE_PROMPTS.forEach((key) => readRecord(state.prompts[key], stored.prompts?.[key]));
  return state;
}

function readJson(key) {
  const stored = localStorage.getItem(key);
  return stored ? JSON.parse(stored) : null;
}

/**
 * Load prompt state from localStorage
 * @returns {Object} Prompt state (defaults if nothing is stored)
 */
export function loadPromptState() {
  let state;
  try {
    state = normalize(readJson(STORAGE_KEY));
  } catch (error) {
    console.error('Failed to load prompt state:', error);
    state = emptyState();
  }
  try {
    return readDevicePart(state, readJson(DEVICE_KEY));
  } catch (error) {
    console.error('Failed to load the new look prompt state:', error);
    return state;
  }
}

/**
 * Save prompt state to localStorage
 * @param {Object} state - Prompt state
 */
export function savePromptState(state) {
  // This device's part goes to its own key, never synced; the rest as before.
  const { newLook, ...shared } = state;
  const prompts = { ...(state.prompts ?? {}) };
  const devicePrompts = {};
  DEVICE_PROMPTS.forEach((key) => {
    if (prompts[key]) devicePrompts[key] = prompts[key];
    delete prompts[key];
  });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...shared, prompts }));
    notifyLocalWrite(STORAGE_KEY);
  } catch (error) {
    console.error('Failed to save prompt state:', error);
  }
  try {
    localStorage.setItem(DEVICE_KEY, JSON.stringify({ newLook, prompts: devicePrompts }));
  } catch (error) {
    console.error('Failed to save the new look prompt state:', error);
  }
}

/**
 * Clear all prompt history (used by tests and manual QA)
 */
export function resetPromptState() {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(DEVICE_KEY);
    notifyLocalWrite(STORAGE_KEY);
  } catch (error) {
    console.error('Failed to clear prompt state:', error);
  }
  notify(emptyState());
}

const listeners = new Set();

function notify(state) {
  listeners.forEach((listener) => {
    try {
      listener(state);
    } catch (error) {
      console.error('Prompt state listener failed:', error);
    }
  });
}

/**
 * Subscribe to prompt state changes — a speech finishing, a prompt being shown
 * or resolved, or the history being cleared.
 * @param {Function} listener - Called with the new state
 * @returns {Function} Unsubscribe function
 */
export function subscribeToPromptState(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const forceListeners = new Set();

/**
 * Subscribe to manual "show this prompt now" requests from the debug panel.
 * @param {Function} listener - Called with the prompt key to show
 * @returns {Function} Unsubscribe function
 */
export function subscribeToForcedPrompt(listener) {
  forceListeners.add(listener);
  return () => forceListeners.delete(listener);
}

/**
 * Put a prompt on screen right now, skipping every cadence gate and the polite
 * delay after a speech. For the debug panel only: it deliberately records no
 * ask, so forcing a prompt cannot skew the cadence being tested. Answering or
 * declining a forced prompt still writes the real resolution.
 *
 * @param {string} key - CLUB_PROMPT or REVIEW_PROMPT
 */
export function forcePrompt(key) {
  forceListeners.forEach((listener) => {
    try {
      listener(key);
    } catch (error) {
      console.error('Forced prompt listener failed:', error);
    }
  });
}

/**
 * Count a finished speech — the signal that the app just did its job.
 * @param {Object} [options]
 * @param {boolean} [options.newLook] - Finished on design B: counts towards
 *   the new look's question too (its speeches, and today as a day it was used)
 * @param {number} [options.now] - Current epoch ms
 * @returns {Object} Updated prompt state
 */
export function recordSpeechFinished({ newLook = false, now = Date.now() } = {}) {
  const state = loadPromptState();
  state.speechesFinished += 1;
  if (newLook) {
    state.newLook.speeches += 1;
    const today = localDay(now);
    if (!state.newLook.days.includes(today)) {
      state.newLook.days = [...state.newLook.days, today].slice(-MAX_NEW_LOOK_DAYS);
    }
  }
  savePromptState(state);
  notify(state);
  return state;
}

/**
 * Count a switch back from the new look to the old one. The second brings the
 * "What made you switch back?" question (NEW_LOOK_REVERT_PROMPT).
 * @returns {number} How many times this device has switched back
 */
export function recordNewLookRevert() {
  const state = loadPromptState();
  state.newLook.reverts += 1;
  savePromptState(state);
  notify(state);
  return state.newLook.reverts;
}

/**
 * Whether a prompt is allowed to show right now.
 * @param {string} key - CLUB_PROMPT or REVIEW_PROMPT
 * @param {Object} state - Prompt state
 * @param {number} [now] - Current epoch ms
 * @param {Object} [options]
 * @param {boolean} [options.ignoreTimeGates] - Skip the global cooldown and the
 *   days-between-asks wait. Defaults to on in dev builds; pass explicitly to pin
 *   the behaviour regardless of environment.
 * @returns {boolean}
 */
export function isPromptDue(key, state, now = Date.now(), options = {}) {
  const { ignoreTimeGates = isPromptDebugMode() } = options;
  const rules = PROMPT_RULES[key];
  const record = state?.prompts?.[key];
  if (!rules || !record) return false;

  // Answered or explicitly declined: done asking, forever.
  if (record.resolution) return false;
  if (record.asks >= rules.maxAsks) return false;

  // Asked about a switch the user just made: no cooldown, no speech count.
  if (key === NEW_LOOK_REVERT_PROMPT) {
    return (state.newLook?.reverts ?? 0) >= NEW_LOOK_REVERTS_BEFORE_ASK;
  }

  // A prompt of any kind shown recently blocks this one.
  if (
    !ignoreTimeGates &&
    state.lastPromptAt &&
    now - state.lastPromptAt < GLOBAL_COOLDOWN_DAYS * DAY_MS
  ) {
    return false;
  }

  if (key === NEW_LOOK_PROMPT) {
    const used = state.newLook ?? { days: [], speeches: 0 };
    return used.days.length >= NEW_LOOK_FEEDBACK_DAYS && used.speeches >= NEW_LOOK_FEEDBACK_SPEECHES;
  }

  if (record.asks === 0) {
    return state.speechesFinished >= rules.firstAskAfterSpeeches;
  }

  // Re-asking needs both more usage and more elapsed time, so a heavy user in a
  // single week is not asked repeatedly.
  const usedEnough =
    state.speechesFinished - record.lastAskAtSpeeches >= rules.speechesBetweenAsks;
  const waitedEnough = ignoreTimeGates || now - record.lastAskAt >= rules.daysBetweenAsks * DAY_MS;
  return usedEnough && waitedEnough;
}

/**
 * Pick the prompt to show, or null if none is due.
 * @param {Object} state - Prompt state
 * @param {number} [now] - Current epoch ms
 * @param {string[]} [enabled] - Prompts this app supports (DEFAULT_PROMPTS if omitted)
 * @param {Object} [options] - Forwarded to isPromptDue
 * @returns {string|null} Prompt key
 */
export function selectDuePrompt(state, now = Date.now(), enabled = DEFAULT_PROMPTS, options = {}) {
  return (
    PROMPT_ORDER.find((key) => enabled.includes(key) && isPromptDue(key, state, now, options)) ||
    null
  );
}

/**
 * Record that a prompt was put on screen. Dismissing it needs no further call:
 * an unanswered ask simply counts against the cadence.
 * @param {string} key - Prompt key
 * @param {number} [now] - Current epoch ms
 * @returns {Object} Updated prompt state
 */
export function markPromptShown(key, now = Date.now()) {
  const state = loadPromptState();
  const record = state.prompts[key];
  if (!record) return state;

  record.asks += 1;
  record.lastAskAt = now;
  record.lastAskAtSpeeches = state.speechesFinished;
  state.lastPromptAt = now;
  savePromptState(state);
  notify(state);
  return state;
}

function resolve(key, resolution) {
  const state = loadPromptState();
  if (!state.prompts[key]) return state;
  state.prompts[key].resolution = resolution;
  savePromptState(state);
  notify(state);
  return state;
}

/**
 * Record that the user answered a prompt (submitted the club, opened the review
 * page). It is never shown again.
 * @param {string} key - Prompt key
 * @returns {Object} Updated prompt state
 */
export function markPromptAnswered(key) {
  return resolve(key, RESOLUTION_ANSWERED);
}

/**
 * Record that the user asked not to see a prompt again.
 * @param {string} key - Prompt key
 * @returns {Object} Updated prompt state
 */
export function markPromptDeclined(key) {
  return resolve(key, RESOLUTION_DECLINED);
}

/**
 * Whether the footer's Upgrade button should carry a "New" badge: the quiet
 * half of the Pro announcement, for someone who closed the modal or has not
 * finished a speech since Pro was released. It goes once the user has looked at
 * Pro (any Upgrade dialog marks the announcement answered) or
 * PRO_LAUNCH_BADGE_DAYS after the announcement was shown.
 *
 * Release and plan gates are the caller's: this only reads the history.
 *
 * @param {Object} state - Prompt state
 * @param {number} [now] - Current epoch ms
 * @returns {boolean}
 */
export function isProLaunchBadgeDue(state, now = Date.now()) {
  const record = state?.prompts?.[PRO_LAUNCH_PROMPT];
  if (!record || record.resolution) return false;
  if (record.asks === 0) return true;
  return now - record.lastAskAt < PRO_LAUNCH_BADGE_DAYS * DAY_MS;
}
