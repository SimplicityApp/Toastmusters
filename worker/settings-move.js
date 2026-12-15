import { readSession } from './auth.js';
import { json, methodNotAllowed, notConfigured, notFound, unauthorized } from './http.js';
import { seenKey } from './seen.js';
import {
  SETTINGS_MOVE_MAX_BYTES,
  cleanMovableSettings,
  settingsMoveRole,
} from '../packages/shared/settingsMove.js';

/**
 * The server half of carrying settings from the Zoom app's old address to its
 * new one (packages/shared/settingsMove.js has the why).
 *
 *   PUT /api/zoom/settings-move   on the old Zoom host: save this user's copy
 *   GET /api/zoom/settings-move   on the new Zoom host: read it back
 *
 * The uid always comes from the signed session token, never from the body, as
 * for /api/profile. The host decides which half is allowed: only the old
 * address writes, so the new one can never overwrite the copy with the empty
 * storage it starts with, and only the new address reads.
 *
 * One record per user in PROFILES, `move:zoom:<uid>` → { v, savedAt, settings },
 * kept for COPY_TTL_SECONDS after its last write and then dropped by KV. It is
 * not deleted on restore, so a user's second computer can restore it too.
 * purgeUserData (worker/user-data.js) deletes it on uninstall.
 *
 * `ZOOM_SETTINGS_MOVE: "0"` switches both halves off: the endpoint answers 404
 * and the shell carries no role, so the app neither saves nor restores.
 */

export const moveKey = (uid) => `move:zoom:${uid}`;

/** About four months: the move's 90-day window after approval, and a margin. */
export const COPY_TTL_SECONDS = 120 * 24 * 60 * 60;

/**
 * This host's half of the move, or null when it has none or the move is off.
 *
 * @param {string} hostname
 * @param {Object} env
 * @returns {'save'|'restore'|null}
 */
export function settingsMoveRoleFor(hostname, env) {
  if (env?.ZOOM_SETTINGS_MOVE === '0') return null;
  return settingsMoveRole(hostname);
}

/**
 * The marker fetchZoomShell stamps into the Zoom shell, so the app knows its
 * half without matching host names itself. Empty when the host has none.
 *
 * @param {URL} url
 * @param {Object} env
 * @returns {string}
 */
export function settingsMoveMarker(url, env) {
  const role = settingsMoveRoleFor(url.hostname, env);
  return role ? `<meta name="tt-settings-move" content="${role}">` : '';
}

async function readBody(request) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > SETTINGS_MOVE_MAX_BYTES) return { tooLarge: true };
  const text = await request.text();
  if (text.length > SETTINGS_MOVE_MAX_BYTES) return { tooLarge: true };
  try {
    return { body: JSON.parse(text) };
  } catch {
    return { invalid: true };
  }
}

/**
 * @param {Request} request
 * @param {Object} env - PROFILES, SESSION_SIGNING_KEY, ZOOM_SETTINGS_MOVE
 * @param {URL} url
 * @param {{now?: number}} [options]
 * @returns {Promise<Response>}
 */
export async function handleSettingsMove(request, env, url, { now = Date.now() } = {}) {
  const role = settingsMoveRoleFor(url.hostname, env);
  if (!role) return notFound();
  if (!env.PROFILES) return notConfigured('Settings storage');

  const session = readSession(request, env);
  if (!session?.uid) return unauthorized();

  if (request.method === 'PUT') {
    if (role !== 'save') return methodNotAllowed();
    const { body, tooLarge, invalid } = await readBody(request);
    if (tooLarge) return json({ error: 'Settings too large' }, 413);
    if (invalid) return json({ error: 'Invalid JSON' }, 400);
    const settings = cleanMovableSettings(body?.settings);
    if (!settings) return json({ error: 'Invalid settings' }, 400);

    await env.PROFILES.put(moveKey(session.uid), JSON.stringify({ v: 1, savedAt: now, settings }), {
      expirationTtl: COPY_TTL_SECONDS,
    });
    return json({ saved: true, count: Object.keys(settings).length });
  }

  if (request.method === 'GET') {
    if (role !== 'restore') return methodNotAllowed();
    const stored = await env.PROFILES.get(moveKey(session.uid), 'json');
    const settings = cleanMovableSettings(stored?.settings);
    if (settings) {
      return json({ copy: { savedAt: Number(stored.savedAt) || null, settings } });
    }
    // No copy: say whether this account has used the timer before, so the app
    // can tell someone it missed apart from someone new. Read only; the
    // first-open endpoint (worker/seen.js) is the one that records an account.
    let knownAccount = false;
    try {
      knownAccount = (await env.PROFILES.get(seenKey(session.uid))) !== null;
    } catch {
      knownAccount = false;
    }
    return json({ copy: null, knownAccount });
  }

  return methodNotAllowed();
}
