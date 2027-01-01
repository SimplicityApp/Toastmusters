import { notifyLocalWrite } from './storageEvents.js';

/**
 * Write a key and announce it. Every setter below goes through this so the sync
 * layer learns about a change without being wired into each one.
 */
function persist(key, serialized) {
  localStorage.setItem(key, serialized);
  notifyLocalWrite(key);
}

/** Remove a key and announce it, for the same reason. */
function forget(key) {
  localStorage.removeItem(key);
  notifyLocalWrite(key);
}

const STORAGE_KEYS = {
  AGENDA: 'toastmaster_agenda',
  REPORTS: 'toastmaster_reports',
  ROLE_RULES: 'toastmaster_role_rules',
  ROLE_ORDER: 'toastmaster_role_order',
  HIDDEN_BUILTIN_ROLES: 'toastmaster_hidden_builtin_roles',
  OVERLAY_MODE: 'toastmaster_overlay_mode',
  TIME_INPUT_MODE: 'toastmaster_time_input_mode',
  STAGE_CLOCK_HIDDEN: 'toastmaster_stage_clock_hidden',
  REVEAL_FACE_WHEN_IDLE: 'toastmaster_reveal_face_when_idle',
  OVERLAY_TIME_READOUT: 'toastmaster_overlay_time_readout',
  TIMER_SESSION: 'toastmaster_timer_session',
  SPEAKERS_TIMED: 'toastmaster_speakers_timed',
  SPEAKER_INSERT_POSITION: 'toastmaster_speaker_insert_position',
  SPEAKER_ENTER_ACTION: 'toastmaster_speaker_enter_action',
};

/**
 * Save agenda to localStorage
 * @param {Array} agenda - Agenda items array
 */
export function saveAgenda(agenda) {
  try {
    persist(STORAGE_KEYS.AGENDA, JSON.stringify(agenda));
  } catch (error) {
    console.error('Failed to save agenda:', error);
  }
}

/**
 * Load agenda from localStorage
 * @returns {Array} Agenda items array or empty array
 */
export function loadAgenda() {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.AGENDA);
    return stored ? JSON.parse(stored) : [];
  } catch (error) {
    console.error('Failed to load agenda:', error);
    return [];
  }
}

/**
 * Clear agenda from localStorage
 */
export function clearAgenda() {
  try {
    forget(STORAGE_KEYS.AGENDA);
  } catch (error) {
    console.error('Failed to clear agenda:', error);
  }
}

/**
 * Save reports to localStorage
 * @param {Array} reports - Reports array
 */
export function saveReports(reports) {
  try {
    persist(STORAGE_KEYS.REPORTS, JSON.stringify(reports));
  } catch (error) {
    console.error('Failed to save reports:', error);
  }
}

/**
 * Load reports from localStorage
 * @returns {Array} Reports array or empty array
 */
export function loadReports() {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.REPORTS);
    return stored ? JSON.parse(stored) : [];
  } catch (error) {
    console.error('Failed to load reports:', error);
    return [];
  }
}

/**
 * Clear reports from localStorage
 */
export function clearReports() {
  try {
    forget(STORAGE_KEYS.REPORTS);
    // The names behind the speaker count (speakersTimed.js) are the same
    // speakers the reports list.
    forget(STORAGE_KEYS.SPEAKERS_TIMED);
    // A meeting's poll draft and closed results (polls.js) go with its reports,
    // except a poll still open: its owner has yet to close it.
    let openPoll = false;
    try {
      openPoll = Boolean(JSON.parse(localStorage.getItem('toastmaster_poll_draft') ?? 'null')?.poll?.id);
    } catch {
      // Unreadable: nothing worth keeping.
    }
    if (!openPoll) localStorage.removeItem('toastmaster_poll_draft');
    localStorage.removeItem('toastmaster_poll_results');
  } catch (error) {
    console.error('Failed to clear reports:', error);
  }
}

/**
 * Save custom role rules to localStorage
 * @param {Object} roleRules - Role rules object
 */
export function saveRoleRules(roleRules) {
  try {
    persist(STORAGE_KEYS.ROLE_RULES, JSON.stringify(roleRules));
  } catch (error) {
    console.error('Failed to save role rules:', error);
  }
}

/**
 * Load custom role rules from localStorage
 * @returns {Object} Role rules object or null
 */
export function loadRoleRules() {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.ROLE_RULES);
    return stored ? JSON.parse(stored) : null;
  } catch (error) {
    console.error('Failed to load role rules:', error);
    return null;
  }
}

/**
 * Load custom role names order from localStorage (user-added roles only, in order)
 * @returns {string[]} Array of custom role names or empty array
 */
export function loadRoleOrder() {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.ROLE_ORDER);
    return stored ? JSON.parse(stored) : [];
  } catch (error) {
    console.error('Failed to load role order:', error);
    return [];
  }
}

/**
 * Save custom role names order to localStorage
 * @param {string[]} order - Array of custom role names
 */
export function saveRoleOrder(order) {
  try {
    persist(STORAGE_KEYS.ROLE_ORDER, JSON.stringify(order));
  } catch (error) {
    console.error('Failed to save role order:', error);
  }
}

/**
 * Load hidden built-in role names from localStorage (removed by user; restored by "Reset All to Defaults")
 * @returns {string[]} Array of built-in role names to hide
 */
export function loadHiddenBuiltinRoles() {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.HIDDEN_BUILTIN_ROLES);
    return stored ? JSON.parse(stored) : [];
  } catch (error) {
    console.error('Failed to load hidden built-in roles:', error);
    return [];
  }
}

/**
 * Save hidden built-in role names to localStorage
 * @param {string[]} hidden - Array of built-in role names to hide
 */
export function saveHiddenBuiltinRoles(hidden) {
  try {
    persist(STORAGE_KEYS.HIDDEN_BUILTIN_ROLES, JSON.stringify(hidden));
  } catch (error) {
    console.error('Failed to save hidden built-in roles:', error);
  }
}

/**
 * Save overlay mode to localStorage
 * @param {string} mode - Overlay mode ('card' or 'camera')
 */
export function saveOverlayMode(mode) {
  try {
    persist(STORAGE_KEYS.OVERLAY_MODE, mode);
  } catch (error) {
    console.error('Failed to save overlay mode:', error);
  }
}

/**
 * Load overlay mode from localStorage
 * @returns {string|null} Overlay mode or null
 */
export function loadOverlayMode() {
  try {
    return localStorage.getItem(STORAGE_KEYS.OVERLAY_MODE);
  } catch (error) {
    console.error('Failed to load overlay mode:', error);
    return null;
  }
}

/**
 * Save the count-up readout settings for the pushed background: where it
 * sits, how big it is, and whether it shows at all.
 * @param {{x: number, y: number, scale: number, visible: boolean}} readout
 */
export function saveOverlayTimeReadout(readout) {
  try {
    persist(STORAGE_KEYS.OVERLAY_TIME_READOUT, JSON.stringify(readout));
  } catch (error) {
    console.error('Failed to save overlay time readout:', error);
  }
}

/**
 * Load the count-up readout settings. Field-tolerant: each field comes back
 * only if it was saved valid, so a caller can fall back per field.
 * @returns {{x?: number, y?: number, scale?: number, visible?: boolean}|null}
 */
export function loadOverlayTimeReadout() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.OVERLAY_TIME_READOUT);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const readout = {};
    const x = Number(parsed.x);
    const y = Number(parsed.y);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      readout.x = Math.min(1, Math.max(0, x));
      readout.y = Math.min(1, Math.max(0, y));
    }
    const scale = Number(parsed.scale);
    if (Number.isFinite(scale) && scale > 0) readout.scale = scale;
    if (typeof parsed.visible === 'boolean') readout.visible = parsed.visible;
    return Object.keys(readout).length ? readout : null;
  } catch (error) {
    console.error('Failed to load overlay time readout:', error);
    return null;
  }
}

/**
 * Save whether the video modes drop their overlay between speeches, handing the
 * organizer their own background back.
 * @param {boolean} reveal - True to show the organizer's own background when idle
 */
export function saveRevealFaceWhenIdle(reveal) {
  try {
    persist(STORAGE_KEYS.REVEAL_FACE_WHEN_IDLE, String(reveal));
  } catch (error) {
    console.error('Failed to save reveal-face-when-idle:', error);
  }
}

/**
 * Load whether the video modes drop their overlay between speeches.
 *
 * @returns {boolean} Defaults to false — only an explicit 'true' turns it on.
 *   Off by default because in Timer + Camera every reveal costs a Zoom
 *   confirmation dialog, by Zoom's design: there is no silent way to take a
 *   virtual background off. Once per speech is enough to wear an organizer down,
 *   so the color stays up and the clear button takes it off once, when asked.
 */
export function loadRevealFaceWhenIdle() {
  try {
    return localStorage.getItem(STORAGE_KEYS.REVEAL_FACE_WHEN_IDLE) === 'true';
  } catch (error) {
    console.error('Failed to load reveal-face-when-idle:', error);
    return false;
  }
}

/**
 * Save whether the stage-mode countdown is hidden. Remembered across meetings:
 * a club that finds a ticking clock distracting for its speakers wants it off
 * every time, not once per session.
 * @param {boolean} hidden
 */
export function saveStageClockHidden(hidden) {
  try {
    persist(STORAGE_KEYS.STAGE_CLOCK_HIDDEN, String(hidden));
  } catch (error) {
    console.error('Failed to save stage clock visibility:', error);
  }
}

/**
 * Load whether the stage-mode countdown is hidden.
 * @returns {boolean} Defaults to false, so the clock shows until hidden
 */
export function loadStageClockHidden() {
  try {
    return localStorage.getItem(STORAGE_KEYS.STAGE_CLOCK_HIDDEN) === 'true';
  } catch (error) {
    console.error('Failed to load stage clock visibility:', error);
    return false;
  }
}

const timeInputModeListeners = new Set();
// The mode while it could not be written (storage full or blocked): the switch
// still works until the next load.
let unsavedTimeInputMode = null;

/**
 * Save time input mode to localStorage and notify subscribers
 * @param {string} mode - 'minsec' or 'seconds'
 */
export function saveTimeInputMode(mode) {
  try {
    persist(STORAGE_KEYS.TIME_INPUT_MODE, mode);
    unsavedTimeInputMode = null;
  } catch (error) {
    console.error('Failed to save time input mode:', error);
    unsavedTimeInputMode = mode;
  }
  for (const listener of timeInputModeListeners) {
    try {
      listener();
    } catch {
      // One bad subscriber must not stop the others hearing about it.
    }
  }
}

/**
 * Every switch and time field on screen shows the same mode, so each reads it
 * through this and loadTimeInputMode (useSyncExternalStore), not a copy (#348).
 * @param {() => void} listener
 * @returns {() => void} unsubscribe
 */
export function subscribeTimeInputMode(listener) {
  timeInputModeListeners.add(listener);
  return () => timeInputModeListeners.delete(listener);
}

/**
 * Load time input mode from localStorage
 * @returns {string} 'minsec' or 'seconds' (defaults to 'minsec')
 */
export function loadTimeInputMode() {
  if (unsavedTimeInputMode) return unsavedTimeInputMode;
  try {
    return localStorage.getItem(STORAGE_KEYS.TIME_INPUT_MODE) || 'minsec';
  } catch (error) {
    console.error('Failed to load time input mode:', error);
    return 'minsec';
  }
}

/**
 * Save where a speaker added mid-meeting goes (#168): right after the speaker on
 * the timer, or at the end of the agenda. Synced, so the Zoom app's two looks and
 * the web Live tab agree on every device.
 * @param {'afterActive'|'end'} position
 */
export function saveSpeakerInsertPosition(position) {
  try {
    persist(STORAGE_KEYS.SPEAKER_INSERT_POSITION, position === 'end' ? 'end' : 'afterActive');
  } catch (error) {
    console.error('Failed to save speaker insert position:', error);
  }
}

/**
 * Load where a speaker added mid-meeting goes.
 * @returns {'afterActive'|'end'} Defaults to 'afterActive': Table Topics
 *   speakers are picked on the spot and speak next, not after the whole agenda.
 */
export function loadSpeakerInsertPosition() {
  try {
    return localStorage.getItem(STORAGE_KEYS.SPEAKER_INSERT_POSITION) === 'end' ? 'end' : 'afterActive';
  } catch (error) {
    console.error('Failed to load speaker insert position:', error);
    return 'afterActive';
  }
}

/**
 * Save what Enter does in the name field while a speaker is loaded (#168):
 * update that speaker with the staged edit, or add the typed name as a new one.
 * @param {'update'|'add'} action
 */
export function saveSpeakerEnterAction(action) {
  try {
    persist(STORAGE_KEYS.SPEAKER_ENTER_ACTION, action === 'add' ? 'add' : 'update');
  } catch (error) {
    console.error('Failed to save speaker enter action:', error);
  }
}

/**
 * Load what Enter does in the name field while a speaker is loaded.
 * @returns {'update'|'add'} Defaults to 'update': typing over the name of the
 *   speaker on the timer is usually a spelling fix.
 */
export function loadSpeakerEnterAction() {
  try {
    return localStorage.getItem(STORAGE_KEYS.SPEAKER_ENTER_ACTION) === 'add' ? 'add' : 'update';
  } catch (error) {
    console.error('Failed to load speaker enter action:', error);
    return 'update';
  }
}

/**
 * Save the speech the timer is in the middle of, so a webview that is torn
 * down mid-speech — Zoom kills it when the app is closed — can pick the clock
 * back up where it was instead of at zero.
 *
 * Device-local on purpose, and absent from the synced profile: it describes
 * what this machine's clock is doing right now, which no other device should
 * inherit.
 *
 * @param {{speaker: Object, activeSpeakerId: (string|null), running: boolean,
 *   baseElapsed: number, startedAt: (number|null), savedAt: number}} session
 *   `baseElapsed` is the seconds accumulated before `startedAt`; while running,
 *   elapsed now is baseElapsed plus the wall-clock time since startedAt.
 */
export function saveTimerSession(session) {
  try {
    persist(STORAGE_KEYS.TIMER_SESSION, JSON.stringify(session));
  } catch (error) {
    console.error('Failed to save timer session:', error);
  }
}

/**
 * Load the in-progress speech, if one was saved and its shape still makes
 * sense. Anything malformed reads as no session: a bad record must never be
 * able to boot the timer into a broken state.
 *
 * @returns {{speaker: Object, activeSpeakerId: (string|null), running: boolean,
 *   baseElapsed: number, startedAt: (number|null), savedAt: number}|null}
 */
export function loadTimerSession() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.TIMER_SESSION);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const { speaker, running, baseElapsed, startedAt, savedAt } = parsed;
    if (!speaker || typeof speaker !== 'object' || !speaker.rules || typeof speaker.rules !== 'object') return null;
    if (typeof running !== 'boolean') return null;
    if (!Number.isFinite(baseElapsed) || baseElapsed < 0) return null;
    if (!Number.isFinite(savedAt)) return null;
    if (running && !Number.isFinite(startedAt)) return null;
    return {
      speaker,
      activeSpeakerId: typeof parsed.activeSpeakerId === 'string' ? parsed.activeSpeakerId : null,
      running,
      baseElapsed,
      startedAt: running ? startedAt : null,
      savedAt,
    };
  } catch (error) {
    console.error('Failed to load timer session:', error);
    return null;
  }
}

/**
 * Forget the in-progress speech: it finished, was reset, or gave way to
 * another speaker.
 */
export function clearTimerSession() {
  try {
    forget(STORAGE_KEYS.TIMER_SESSION);
  } catch (error) {
    console.error('Failed to clear timer session:', error);
  }
}

/**
 * Keep who has been timed in this meeting, so the count survives the webview
 * reload that is routine mid-meeting (speakersTimed.js). Device-local like the
 * timer session: these are names, and only their number may leave the device.
 *
 * @param {{scope: string, names: string[]}} record
 */
export function saveSpeakersTimed(record) {
  try {
    persist(STORAGE_KEYS.SPEAKERS_TIMED, JSON.stringify(record));
  } catch (error) {
    console.error('Failed to save the speakers timed:', error);
  }
}

/**
 * Load who has been timed, or null when nothing usable is stored.
 *
 * @returns {{scope: string, names: string[]}|null}
 */
export function loadSpeakersTimed() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEYS.SPEAKERS_TIMED) ?? 'null');
    return stored && Array.isArray(stored.names) ? stored : null;
  } catch (error) {
    console.error('Failed to load the speakers timed:', error);
    return null;
  }
}

/**
 * Clear all stored data
 */
export function clearAllStorage() {
  try {
    Object.values(STORAGE_KEYS).forEach(key => {
      forget(key);
    });
  } catch (error) {
    console.error('Failed to clear storage:', error);
  }
}
