/**
 * Carrying a user's settings from the Zoom app's old address to its new one.
 *
 * The December 2026 release moves the Zoom app's Home URL from
 * zoom.timer(-dev).simple-tech.app to zoom.timer(-dev).toastmusters.com.
 * Browser storage belongs to an origin, so the new address would open empty
 * for everyone. The two origins cannot read each other's storage, and Zoom for
 * Windows refuses a page that goes to a host off the Marketplace Domain Allow
 * List, so a page-to-page hand-off is not an option. What both addresses can
 * reach is their own host, served by the same Worker. So:
 *
 *   - On the old address, the app saves a copy of these settings under the
 *     Zoom user ID (PUT SETTINGS_MOVE_ENDPOINT), again whenever they change.
 *   - On the new address, on a device's first open, it reads that copy back
 *     once (GET), writes it to storage and reloads.
 *
 * The privacy policy already says an identified user's preferences (timing
 * rules, roles, agenda, display options) are kept against their Zoom user ID.
 * Timing reports are deliberately not here: on a free device they "stay on the
 * device and are never sent to us". Card artwork and sounds are not here
 * either: their settings point at pictures and tracks kept in IndexedDB, which
 * do not move, and both are Pro, whose own sync brings them back.
 *
 * Shared by the Worker (which accepts only these keys) and the Zoom app.
 * Remove the whole mechanism once the old address is retired
 * (docs/DOMAIN_MIGRATION.md, Phase 5).
 */

export const SETTINGS_MOVE_ENDPOINT = '/api/zoom/settings-move';

/**
 * The localStorage keys that move. Every value is the stored string as is.
 */
export const SETTINGS_MOVE_KEYS = Object.freeze([
  // The settings that already follow a user between devices
  // (profileMerge.js SYNCED_KEYS), less the card artwork.
  'toastmaster_agenda',
  'toastmaster_role_rules',
  'toastmaster_role_order',
  'toastmaster_hidden_builtin_roles',
  'toastmaster_overlay_mode',
  'toastmaster_time_input_mode',
  'toastmaster_stage_clock_hidden',
  'toastmaster_reveal_face_when_idle',
  'toastmaster_overlay_time_readout',
  'toastmaster_prompts',
  'toastmaster_speaker_insert_position',
  'toastmaster_speaker_enter_action',
  'toastmaster_poll_template',
  // Which look the user picked, so someone who tried the new look keeps it.
  'toastmaster_new_look_choice',
  // A club member's choice between the club's timing rules and cards and their
  // own ('club' | 'personal', 'club' | 'own'). Unset means the club's, so
  // without these a member who runs their own rules would find the club's.
  'toastmaster_preset_source',
  'toastmaster_card_source',
  // Notes and tours already closed, so the new address does not show them
  // all again to someone who has used the timer for months.
  'toastmaster_announcements_dismissed',
  'toastmaster_guide_welcome_closed',
  'toastmaster_guide_auto_started',
  'toastmaster_new_look_banner_closed',
  'toastmaster_new_look_try_closed',
  'toastmaster_old_look_note_closed',
  'toastmaster_b_coach_seen',
  'toastmaster_pro_tour_started',
]);

const MOVABLE = new Set(SETTINGS_MOVE_KEYS);

/** A copy is a few KB; this keeps the endpoint from being free storage. */
export const SETTINGS_MOVE_MAX_BYTES = 128 * 1024;

const OLD_ZOOM_HOST = /^zoom\.timer(-dev)?\.simple-tech\.app$/;
const NEW_ZOOM_HOST = /^zoom\.timer(-dev)?\.toastmusters\.com$/;

/**
 * What this host does in the move: the old address saves the copy, the new
 * one restores it. Any other host (the website, local development) neither.
 *
 * @param {string} hostname
 * @returns {'save'|'restore'|null}
 */
export function settingsMoveRole(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (OLD_ZOOM_HOST.test(host)) return 'save';
  if (NEW_ZOOM_HOST.test(host)) return 'restore';
  return null;
}

/**
 * The movable settings this device holds, as stored strings. Keys it does not
 * hold are left out, so restoring never writes an empty value over a default.
 *
 * @param {Storage} [storage]
 * @returns {Record<string, string>}
 */
export function readMovableSettings(storage = globalThis.localStorage) {
  const settings = {};
  if (!storage) return settings;
  for (const key of SETTINGS_MOVE_KEYS) {
    let value = null;
    try {
      value = storage.getItem(key);
    } catch {
      value = null;
    }
    if (typeof value === 'string') settings[key] = value;
  }
  return settings;
}

/**
 * Keep only what may move: known keys with string values. Anything else came
 * from a client we cannot reason about and is dropped, not stored or written.
 *
 * @param {any} raw
 * @returns {Record<string, string>|null} null when `raw` is not an object
 */
export function cleanMovableSettings(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const settings = {};
  for (const [key, value] of Object.entries(raw)) {
    if (MOVABLE.has(key) && typeof value === 'string') settings[key] = value;
  }
  return settings;
}
