import {
  SETTINGS_MOVE_ENDPOINT,
  SETTINGS_MOVE_KEYS,
  SETTINGS_MOVE_MAX_BYTES,
  cleanMovableSettings,
  onLocalWrite,
  readMovableSettings,
} from '@toastmaster-timer/shared';

/**
 * The Zoom app's half of carrying settings to its new address
 * (packages/shared/settingsMove.js has the why, worker/settings-move.js the
 * server half). Which half this page plays comes from the Worker, stamped into
 * the shell as <meta name="tt-settings-move" content="save|restore">:
 *
 * - **save**, on the old address: keep the server's copy of this user's
 *   settings current. Once when the session answers, then whenever a setting
 *   changes, and when the panel is hidden. A fingerprint of the last copy sent
 *   keeps an unchanged copy from being sent again.
 * - **restore**, on the new address: on a device's very first open (nothing
 *   stored yet), hold the first paint, read the copy back once, write it and
 *   reload, so the app starts with the user's own settings rather than the
 *   defaults. Never again on that device, whatever the outcome.
 */

const MARKER = 'tt-settings-move';

/** New address: what the one restore did. Written once, never cleared. */
export const SETTINGS_MOVE_STATE_KEY = 'toastmaster_settings_move';

/** Old address: the fingerprint of the copy the server last accepted. */
export const SETTINGS_MOVE_SAVED_KEY = 'toastmaster_settings_move_saved';

/** Long enough for a slow session on a slow network; it happens once per device. */
export const RESTORE_TIMEOUT_MS = 10000;

/** An unchanged copy is still sent this often, which also renews its expiry. */
const RESAVE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

// keepalive requests (sent while the panel is being hidden) are capped at
// 64 KiB by the fetch spec; anything bigger goes as an ordinary request.
const KEEPALIVE_MAX_BYTES = 60 * 1024;

const MOVABLE = new Set(SETTINGS_MOVE_KEYS);

/**
 * @param {Document} [doc]
 * @returns {'save'|'restore'|null}
 */
export function readSettingsMoveRole(doc = globalThis.document) {
  const content = doc?.querySelector?.(`meta[name="${MARKER}"]`)?.getAttribute('content');
  return content === 'save' || content === 'restore' ? content : null;
}

function readJson(storage, key) {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeJson(storage, key, value) {
  try {
    storage?.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** What the restore on this device did, or null if it has not run. */
export function readSettingsMoveState(storage = globalThis.localStorage) {
  return readJson(storage, SETTINGS_MOVE_STATE_KEY);
}

/**
 * Whether this load should hold its first paint for a restore: the new
 * address, a device that had nothing stored when the page started
 * (utils/firstOpen.js), and no restore run here before.
 *
 * @param {{role: string|null, fresh: boolean, storage?: Storage}} options
 */
export function shouldHoldForRestore({ role, fresh, storage = globalThis.localStorage }) {
  return role === 'restore' && fresh === true && readSettingsMoveState(storage) === null;
}

const TIMED_OUT = Symbol('timed out');

function within(promise, ms) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), Math.max(0, ms));
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

/**
 * Read the copy back and write it to this device. Records the outcome in
 * SETTINGS_MOVE_STATE_KEY whatever it is, so it runs once per device.
 *
 * Outcomes:
 * - `restored`: a copy was found and written; the caller reloads.
 * - `none`: no copy. `known` says whether the account has used the timer
 *   before, which decides whether the app says something may be missing.
 * - `skipped`: Zoom did not identify the user (a guest, or the app not
 *   approved), so there is no account to look the copy up by.
 * - `failed`: the session or the request did not answer in time, or errored.
 *
 * @param {Object} options
 * @param {Promise<Object>} options.identity - resolveZoomIdentity()'s promise
 * @param {() => string|null} [options.getToken]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {Storage} [options.storage]
 * @param {number} [options.timeoutMs]
 * @param {() => number} [options.now]
 * @returns {Promise<'restored'|'none'|'skipped'|'failed'>}
 */
export async function restoreMovedSettings({
  identity,
  getToken,
  fetchImpl = globalThis.fetch,
  storage = globalThis.localStorage,
  timeoutMs = RESTORE_TIMEOUT_MS,
  now = Date.now,
} = {}) {
  const started = now();
  let outcome;
  try {
    const who = await within(identity, timeoutMs);
    if (who === TIMED_OUT) {
      outcome = { state: 'failed', reason: 'session_timeout' };
    } else if (!who?.identified) {
      outcome = { state: 'skipped', reason: 'not_identified' };
    } else {
      const token = getToken?.() ?? who.token ?? null;
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const response = await within(
        fetchImpl(SETTINGS_MOVE_ENDPOINT, {
          method: 'GET',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          credentials: 'same-origin',
          cache: 'no-store',
          signal: controller?.signal,
        }),
        timeoutMs - (now() - started)
      );
      if (response === TIMED_OUT) {
        controller?.abort();
        outcome = { state: 'failed', reason: 'request_timeout' };
      } else if (response.status === 404) {
        // The move is switched off on the server: nothing to bring over.
        outcome = { state: 'none', known: false, reason: 'off' };
      } else if (!response.ok) {
        outcome = { state: 'failed', reason: `http_${response.status}` };
      } else {
        const body = await response.json();
        const settings = cleanMovableSettings(body?.copy?.settings);
        if (settings) {
          let written = 0;
          for (const [key, value] of Object.entries(settings)) {
            try {
              storage.setItem(key, value);
              written += 1;
            } catch {
              // Storage full or refused: what fits is still worth having.
            }
          }
          outcome = { state: 'restored', count: written, savedAt: Number(body.copy.savedAt) || null };
        } else {
          outcome = { state: 'none', known: body?.knownAccount === true };
        }
      }
    }
  } catch {
    outcome = { state: 'failed', reason: 'error' };
  }

  writeJson(storage, SETTINGS_MOVE_STATE_KEY, { ...outcome, at: now(), reported: false });
  return outcome.state;
}

/**
 * Send the restore's outcome to analytics once. Called on every load; only the
 * first load after a restore has anything to send (the restoring load itself
 * reloads before an event could leave).
 *
 * @param {(name: string, properties?: Object) => void} track
 * @param {Storage} [storage]
 */
export function reportSettingsMove(track, storage = globalThis.localStorage) {
  const state = readSettingsMoveState(storage);
  if (!state || state.reported) return;
  try {
    track('settings_move_restore', {
      outcome: state.state,
      ...(state.reason ? { reason: state.reason } : {}),
      ...(typeof state.count === 'number' ? { settings_count: state.count } : {}),
      ...(typeof state.known === 'boolean' ? { known_account: state.known } : {}),
    });
  } catch {
    return;
  }
  writeJson(storage, SETTINGS_MOVE_STATE_KEY, { ...state, reported: true });
}

/** FNV-1a, 32 bits: enough to tell one copy from the next. */
function fingerprintOf(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Keep the server's copy current, on the old address. Returns a stop function.
 *
 * @param {Object} options
 * @param {() => string|null} options.getToken
 * @param {typeof fetch} [options.fetchImpl]
 * @param {Storage} [options.storage]
 * @param {Window} [options.win]
 * @param {number} [options.debounceMs] - after a setting changes
 * @param {number} [options.intervalMs] - a backstop for writes that announce nothing
 * @param {(count: number) => void} [options.onFirstSave] - the first copy this device sent
 * @param {() => number} [options.now]
 * @returns {() => void}
 */
export function startSettingsMoveSave({
  getToken,
  fetchImpl = globalThis.fetch,
  storage = globalThis.localStorage,
  win = globalThis.window,
  debounceMs = 2000,
  intervalMs = 2 * 60 * 1000,
  onFirstSave,
  now = Date.now,
} = {}) {
  let stopped = false;
  let inFlight = false;
  let again = false;
  let debounce = null;

  async function save({ keepalive = false } = {}) {
    if (stopped) return;
    if (inFlight) {
      again = true;
      return;
    }
    const settings = readMovableSettings(storage);
    const body = JSON.stringify({ settings });
    if (body.length > SETTINGS_MOVE_MAX_BYTES) return;
    const fingerprint = fingerprintOf(body);
    const last = readJson(storage, SETTINGS_MOVE_SAVED_KEY);
    if (last?.fingerprint === fingerprint && now() - (Number(last.at) || 0) < RESAVE_AFTER_MS) return;
    const token = getToken?.();
    if (!token) return;

    inFlight = true;
    try {
      const response = await fetchImpl(SETTINGS_MOVE_ENDPOINT, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body,
        credentials: 'same-origin',
        cache: 'no-store',
        keepalive: keepalive && body.length <= KEEPALIVE_MAX_BYTES,
      });
      if (response?.ok) {
        writeJson(storage, SETTINGS_MOVE_SAVED_KEY, { fingerprint, at: now() });
        if (!last) {
          try {
            onFirstSave?.(Object.keys(settings).length);
          } catch {
            // Analytics must never undo a save.
          }
        }
      }
    } catch {
      // Offline or the Worker down: the next change, the backstop or the next
      // open tries again.
    } finally {
      inFlight = false;
      if (again && !stopped) {
        again = false;
        schedule();
      }
    }
  }

  function schedule() {
    clearTimeout(debounce);
    debounce = setTimeout(() => save(), debounceMs);
  }

  const unsubscribe = onLocalWrite((key) => {
    if (MOVABLE.has(key)) schedule();
  });
  const backstop = setInterval(() => save(), intervalMs);
  const flush = () => save({ keepalive: true });
  const onVisibility = () => {
    if (win?.document?.visibilityState === 'hidden') flush();
  };
  win?.addEventListener?.('pagehide', flush);
  win?.document?.addEventListener?.('visibilitychange', onVisibility);

  save();

  return () => {
    stopped = true;
    clearTimeout(debounce);
    clearInterval(backstop);
    unsubscribe();
    win?.removeEventListener?.('pagehide', flush);
    win?.document?.removeEventListener?.('visibilitychange', onVisibility);
  };
}

// Notices for what the move cannot carry, shown above the tabs through the
// announcement banner. Retired with the rest of this file.
const NOTICE_ENDS = '2027-06-30';

export const SETTINGS_MOVE_NOTICES = Object.freeze({
  failed: Object.freeze({
    id: 'settings-move-failed-2026-12',
    lead: 'New address:',
    text: "your settings couldn't come along. Please set up your timing rules and roles again.",
    tone: 'warning',
    surfaces: ['zoom'],
    ends: NOTICE_ENDS,
  }),
  missing: Object.freeze({
    id: 'settings-move-missing-2026-12',
    lead: 'New address:',
    text: 'if your timing rules or roles are missing, please set them up again.',
    tone: 'info',
    surfaces: ['zoom'],
    ends: NOTICE_ENDS,
  }),
  reports: Object.freeze({
    id: 'settings-move-reports-2026-12',
    lead: 'Moving soon:',
    text: "past reports won't come to the timer's new address. Copy any you want to keep.",
    tone: 'info',
    surfaces: ['zoom'],
    ends: NOTICE_ENDS,
  }),
});

function holdsReports(storage) {
  try {
    const reports = JSON.parse(storage?.getItem('toastmaster_reports') ?? '[]');
    return Array.isArray(reports) && reports.length > 0;
  } catch {
    return false;
  }
}

/**
 * The move's notice for this page, if any, as announcement entries
 * (packages/shared/announcements.js):
 * - new address, the restore failed: say so, and to set things up again.
 * - new address, no copy for an account that has used the timer before: say
 *   things may be missing. A new account hears nothing.
 * - old address, with past reports on the device: say they will not move.
 *
 * @param {{role?: string|null, storage?: Storage}} [options]
 * @returns {Object[]}
 */
export function settingsMoveNotices({ role = readSettingsMoveRole(), storage = globalThis.localStorage } = {}) {
  if (role === 'restore') {
    const state = readSettingsMoveState(storage);
    if (state?.state === 'failed') return [SETTINGS_MOVE_NOTICES.failed];
    if (state?.state === 'none' && state.known === true) return [SETTINGS_MOVE_NOTICES.missing];
    return [];
  }
  if (role === 'save' && holdsReports(storage)) return [SETTINGS_MOVE_NOTICES.reports];
  return [];
}
