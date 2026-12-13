import { setEntitlement } from './entitlement.js';
import { BREAK_ROLE } from './timingRules.js';
import { roleKey } from './roleNames.js';
import {
  AGENDA_FILE_MAX_BYTES,
  AGENDA_IMAGES_MAX,
  AGENDA_ROLES_MAX,
  AGENDA_ROLE_TEXT_MAX,
  AGENDA_TEXT_MAX,
  agendaFileProblem,
  agendaFileType,
  prepareAgendaImages,
} from './agendaImport.js';
import { ROLE_TIME_MAX_SECONDS } from './roleListText.js';

/**
 * Bulk edit roles with AI (#241): the client half of the Worker's roles reader.
 *
 * Text in the simple format (roleListText.js) is read on the device and never
 * sent. What is sent to POST /api/roles/import (worker/roles-import.js) is
 * only what the user asks the AI to read: a pasted text, or an uploaded photo
 * or document. A document whose text is in the simple format comes back as
 * that text, read with no model. The Worker decides who may use it, and it
 * shares one budget with agenda import; nothing here grants anything.
 *
 * The file rules and the picture bands are agenda import's (agendaImport.js):
 * the same uploads, the same limits.
 */

export const ROLES_IMPORT_ENDPOINT = '/api/roles/import';

/** What to tell the user for each way a read can fail. */
export const ROLES_READ_MESSAGES = Object.freeze({
  signed_out: 'Sign in again to read roles with AI.',
  upgrade_required: 'Reading roles with AI is part of Pro.',
  unreleased: 'Reading roles with AI is not available yet.',
  invalid: "That couldn't be read. Try again.",
  text_too_long: 'That text is too long to read. Paste a shorter part.',
  too_large: 'That file is over 5 MB.',
  unsupported: 'That kind of file cannot be read. Use a PDF, Word or Excel file, a text file, or a photo.',
  no_text: 'That PDF has no text in it (it may be a scan). Upload a photo of it instead.',
  unreadable: "That file couldn't be read.",
  no_roles: 'No roles were found in that.',
  rate_limited: 'Too many reads in a minute. Wait a moment and try again.',
  daily_limit: "You've used today's AI reads. Try again tomorrow.",
  unavailable: "AI reading isn't available right now. Try again later.",
});

/** The message for a failed read; never empty. */
export const rolesReadMessage = (reason) => ROLES_READ_MESSAGES[reason] ?? ROLES_READ_MESSAGES.unavailable;

// As agenda import's: the Worker answers both routes the same way, and a 422
// that is not about the file means it found nothing to list.
function reasonFor(status, error) {
  if (status === 401) return 'signed_out';
  if (status === 402) return 'upgrade_required';
  if (status === 404) return 'unreleased';
  if (status === 413) return error === 'text_too_long' ? 'text_too_long' : 'too_large';
  if (status === 415) return 'unsupported';
  if (status === 422) return ['no_text', 'unreadable'].includes(error) ? error : 'no_roles';
  if (status === 429) return error === 'daily_limit' ? 'daily_limit' : 'rate_limited';
  if (status === 400) return 'invalid';
  return 'unavailable';
}

const NO_TIMES = Object.freeze({ green: null, yellow: null, red: null });
const BREAK_KEY = roleKey(BREAK_ROLE);

/** Green, yellow and red as whole seconds, each 1 s to 24 h and rising; else all null. */
function timesOf(role) {
  const times = [role?.green, role?.yellow, role?.red].map((time) =>
    typeof time === 'number' && Number.isFinite(time) ? Math.round(time) : null
  );
  const usable =
    times.every((time) => time !== null && time >= 1 && time <= ROLE_TIME_MAX_SECONDS) && times[0] < times[1] && times[1] < times[2];
  return usable ? { green: times[0], yellow: times[1], red: times[2] } : { ...NO_TIMES };
}

/**
 * Keep only what a role read is made of: `[{name, green, yellow, red}]`, the
 * times all numbers or all null (a role the text names with no time, for the
 * user to check). Names are trimmed, at most 60 characters, never the break,
 * each role once (by roleKey; the first wins), and at most 60 roles. The
 * Worker already does this to the model's answer (AC-20); doing it again here
 * means the review never depends on that.
 *
 * @param {unknown} roles
 * @returns {Array<{name: string, green: number|null, yellow: number|null, red: number|null}>}
 */
export function normalizeRolesRead(roles) {
  const out = [];
  const seen = new Set();
  for (const role of Array.isArray(roles) ? roles : []) {
    const name =
      typeof role?.name === 'string'
        ? role.name
            .replace(/[\u0000-\u001f\u007f]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        : '';
    if (!name || name.length > AGENDA_ROLE_TEXT_MAX) continue;
    const key = roleKey(name) || name;
    if (key === BREAK_KEY || seen.has(key)) continue;
    seen.add(key);
    out.push({ name, ...timesOf(role) });
    if (out.length >= AGENDA_ROLES_MAX) break;
  }
  return out;
}

/**
 * Ask the Worker to read roles: a text the user wants the AI to read, or an
 * uploaded photo or document.
 *
 * Never rejects. `ok: false` carries a `reason` (a key of ROLES_READ_MESSAGES)
 * and, for a 402, the fresh entitlement the Worker answered with.
 *
 * @param {Object} options
 * @param {string} [options.text]
 * @param {Blob[]} [options.files] - sent instead of `text` when given: one document, or the
 *   pictures of one page (see prepareAgendaImages)
 * @param {string[]} [options.roles] - the user's role names, for the model to reuse their spelling
 * @param {() => string|null} [options.getToken] - the Zoom app's session token; the web app's cookie needs none
 * @param {typeof fetch} [options.fetchImpl]
 * @returns {Promise<{ok: true, via: 'format', text: string, provider: null}
 *   | {ok: true, via: 'ai', roles: Array, provider: string|null}
 *   | {ok: false, reason: string, status: number, entitlement: Object|null}>}
 */
export async function requestRolesRead({ text, files, roles = [], getToken, fetchImpl } = {}) {
  const token = getToken?.() ?? null;
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const roleList = (Array.isArray(roles) ? roles : []).slice(0, AGENDA_ROLES_MAX);
  const uploads = (Array.isArray(files) ? files : []).filter(Boolean).slice(0, AGENDA_IMAGES_MAX);

  let body;
  if (uploads.length > 0) {
    // No Content-Type of our own: the browser adds the multipart boundary.
    body = new FormData();
    for (const upload of uploads) body.append('file', upload, upload.name || 'roles');
    body.append('roles', JSON.stringify(roleList));
  } else {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({ text: String(text ?? ''), roles: roleList });
  }

  let response;
  try {
    response = await (fetchImpl ?? fetch)(ROLES_IMPORT_ENDPOINT, {
      method: 'POST',
      headers,
      body,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    return { ok: false, reason: 'unavailable', status: 0, entitlement: null };
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // Not JSON: an edge error page. The status decides.
  }

  if (response.ok) {
    const noRoles = { ok: false, reason: 'no_roles', status: response.status, entitlement: null };
    // A document in the simple format: its text, for the dialog to read as if pasted.
    if (data?.via === 'format') {
      const found = typeof data.text === 'string' ? data.text.slice(0, AGENDA_TEXT_MAX) : '';
      return found.trim() ? { ok: true, via: 'format', text: found, provider: null } : noRoles;
    }
    const found = normalizeRolesRead(data?.roles);
    return found.length > 0 ? { ok: true, via: 'ai', roles: found, provider: data?.provider ?? null } : noRoles;
  }
  return {
    ok: false,
    reason: reasonFor(response.status, data?.error),
    status: response.status,
    entitlement: data?.entitlement ?? null,
  };
}

/** Whether a file goes in as a picture: any image type is worth a try (WebKit decodes HEIC). */
const isPicture = (file) => String(file?.type ?? '').startsWith('image/') || agendaFileType(file)?.kind === 'image';

/** What a read was given, for analytics: 'text', or the kind of file. */
function inputOf(file) {
  if (!file) return 'text';
  if (isPicture(file)) return 'image';
  return agendaFileType(file)?.kind === 'document' ? 'document' : 'file';
}

/**
 * A read as the Bulk edit dialog makes it: a photo is scaled down and, when it
 * is tall, cut into bands first; a text or file the reader cannot take is
 * refused before it is sent; and a failure comes back with the `message` to
 * show. A 402 also records the Worker's fresh entitlement, so the Pro
 * controls lock from then on.
 *
 * Never rejects. Every answer carries `input`: 'text', 'image', 'document' or
 * 'file' (a text or CSV file).
 *
 * @param {Object} options - `text` or one `file`; `roles`, `getToken`, `fetchImpl` as requestRolesRead
 * @param {(file: Blob) => Promise<Blob[]>} [options.prepare] - injectable for tests
 */
export async function readRolesForImport({ text, file, roles, getToken, fetchImpl, prepare = prepareAgendaImages } = {}) {
  const input = inputOf(file);
  const refused = (reason) => ({ ok: false, reason, status: 0, entitlement: null, message: rolesReadMessage(reason), input });
  let files = file ? [file] : null;
  if (!file && String(text ?? '').length > AGENDA_TEXT_MAX) return refused('text_too_long');
  if (file) {
    if (isPicture(file)) {
      try {
        files = await prepare(file);
      } catch {
        // prepareAgendaImages never throws; a stand-in might. The Worker then judges the file as it is.
      }
      if (!Array.isArray(files) || files.length === 0) files = [file];
    }
    const problem =
      files.map(agendaFileProblem).find(Boolean) ??
      (files.reduce((total, each) => total + (Number(each.size) || 0), 0) > AGENDA_FILE_MAX_BYTES ? 'too_large' : null);
    if (problem) return refused(problem);
  }
  const result = await requestRolesRead({ text, files, roles, getToken, fetchImpl });
  if (result.ok) return { ...result, input };
  if (result.reason === 'upgrade_required' && result.entitlement) setEntitlement(result.entitlement);
  return { ...result, message: rolesReadMessage(result.reason), input };
}
