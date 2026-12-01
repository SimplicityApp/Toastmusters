import { parseEasySpeakText } from './easySpeakParser.js';
import { parseSimpleFormatText } from './simpleFormatParser.js';
import { setEntitlement } from './entitlement.js';
import { BREAK_ROLE } from './timingRules.js';

/**
 * Agenda import (#111): one paste box for every format, and the client half of
 * the Worker's AI reader.
 *
 * `matchAgendaFormat` is the free part. It works out which of the formats the
 * app reads a text is in and reads it with that format's own parser, so a paste
 * lands exactly as it did when the user had to pick the format's tab first.
 *
 * `requestAgendaRead` is the Pro part: it sends a text no format matched, or an
 * uploaded photo or document, to POST /api/agenda/import
 * (worker/agenda-import.js). The Worker decides who may use it; nothing here
 * grants anything.
 */

// ---------------------------------------------------------------------------
// Format matching
// ---------------------------------------------------------------------------

// How a row of EasySpeak's role table goes on after the role: nothing (the name
// is on the next line), or a tab or a run of spaces and then the name.
// "Tim Timer (Standard Speech)" and "Timer: Alice" are neither.
const ROW_END = '(?:$| *\\t| {2,}\\S)';
// "1st Speaker", "2nd Evaluator": EasySpeak's signature. Its parser reads a
// speaker or an evaluator only with the number in front, and no club's own
// agenda writes one this way and then a tab.
const ORDINAL_ROW = new RegExp(`^\\s*\\d+(?:st|nd|rd|th)\\s+(?:speaker|evaluator)${ROW_END}`, 'i');
// Its other roles, with or without a number ("2nd Sergeant at Arms"). Every
// club's agenda has these words, so they count only in numbers (see below).
const OTHER_ROLE_ROW = new RegExp(
  `^\\s*(?:\\d+(?:st|nd|rd|th)\\s+)?(?:general\\s+evaluator|table\\s+topics\\s+master|toastmaster|chairperson|timer|grammarian|ah[\\s-]?counter|sergeant\\s+at\\s+arms|toast|moment\\s+of\\s+(?:humou?r|reflection)|public\\s+speaking\\s+tip)${ROW_END}`,
  'i'
);
// The two lines EasySpeak itself prints above the table.
const EASYSPEAK_HEADER = /^\s*(?:actual\s+meeting\s+roles|role\s+cl\s+presenter)\s*$/i;
// Two cells on one line: a row of some table, whoever made it.
const TABLE_ROW = /\S(?:\t| {2,})\S/;

const HAS_BRACKETS = /\([^()]*\)/;
// A clock time ("7:05", "19.30") means a line of a schedule, not a name.
const CLOCK_TIME = /\d{1,2}[:.]\d{2}/;
const NAME_LINE_MAX = 60;
// No agenda row is this long, not even EasySpeak's speech descriptions. The
// parsers scan a line more than once, so a paste (or an uploaded file's text,
// in the Worker) with a line beyond this is left for the user or the AI reader.
const FORMAT_LINE_MAX = 2000;

const linesOf = (text) =>
  String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim());

/**
 * What says a text is an EasySpeak agenda, strongest first, or null:
 *  - 'header': one of the lines EasySpeak prints above its table.
 *  - 'ordinal': a "1st Speaker" row. One is enough, however many lines of
 *    speech details surround it.
 *  - 'rows': its other role rows, when they make up a fifth of the lines (two
 *    stray "General Evaluator" lines in a club's own Word agenda do not), and
 *    the text has no table row that starts with anything else. A home-made
 *    "Speaker 1 <tab> Bob" table would otherwise be read for its Grammarian
 *    and General Evaluator alone.
 */
function easySpeakEvidence(lines) {
  if (lines.some((line) => EASYSPEAK_HEADER.test(line))) return 'header';
  if (lines.some((line) => ORDINAL_ROW.test(line))) return 'ordinal';
  const rows = lines.filter((line) => OTHER_ROLE_ROW.test(line)).length;
  const enough = (rows >= 2 && rows * 5 >= lines.length) || (rows >= 1 && rows * 2 >= lines.length);
  if (!enough) return null;
  return lines.some((line) => TABLE_ROW.test(line) && !OTHER_ROLE_ROW.test(line)) ? null : 'rows';
}

/** Short, no tab and no clock time: what a line of a list of names looks like. */
const isNameLine = (line) => line.trim().length <= NAME_LINE_MAX && !line.includes('\t') && !CLOCK_TIME.test(line);

const NO_FORMAT = Object.freeze({ format: null, strong: false, items: Object.freeze([]) });

/**
 * Which format a text is in, and what that format's parser reads from it.
 *
 * Tried in this order; the first that claims the text and reads someone wins:
 *  1. `easyspeak`: EasySpeak's meeting roles table (see easySpeakEvidence).
 *     Before Simple, because its speech details also end in brackets.
 *  2. `simple`: "Name (Role)", when at least half the lines carry a "(...)"
 *     group and fewer than half carry a clock time (a schedule's "(5-7 min)"
 *     is not a role).
 *  3. `simple` again, not `strong`: a plain list of short lines, as Simple
 *     Format has always taken. Every row then needs a role.
 *  Anything else is `format: null`, for the user (or the AI reader) to deal with.
 *
 * `strict` is for a text nobody is looking at: an uploaded file's, in the
 * Worker. A wrong claim there would come back as "Found N speakers" with some
 * of the people missing, so only a certain read counts: EasySpeak by its own
 * header, or "Name (Role)" lines with no clock times where at least half the
 * roles are ones the user has. A paste is different: its count shows under the
 * box before anything is added.
 *
 * Items are `{name, role, roleText, originalShortRole?}`: `role` is the entry
 * of `roleNames` the row lands on, or null when it lands on none. For
 * EasySpeak that is the role the agenda names, else the built-in the row maps
 * to (see parseEasySpeakText); for Simple, the one the brackets name.
 * `roleText` is the role as written.
 *
 * @param {string} text
 * @param {string[]} [roleNames] - the roles the user can pick
 * @param {{strict?: boolean}} [options]
 * @returns {{format: 'easyspeak'|'simple'|null, strong: boolean,
 *   items: Array<{name: string, role: string|null, roleText: string, originalShortRole?: string|null}>}}
 */
export function matchAgendaFormat(text, roleNames = [], { strict = false } = {}) {
  const lines = linesOf(text);
  if (lines.length === 0 || lines.some((line) => line.length > FORMAT_LINE_MAX)) return NO_FORMAT;

  const evidence = easySpeakEvidence(lines);
  if (evidence && (!strict || evidence === 'header')) {
    const items = parseEasySpeakText(lines.join('\n'), roleNames).map((item) => ({
      name: item.name,
      role: item.role,
      roleText: item.roleText,
      originalShortRole: item.originalShortRole || null,
    }));
    // A claim that reads nobody helps nobody (only untimed roles, or rows its
    // parser cannot read): the text goes on to the next format, or the user.
    if (items.length > 0) return { format: 'easyspeak', strong: true, items };
  }

  const bracketed = lines.filter((line) => HAS_BRACKETS.test(line)).length;
  const timed = lines.filter((line) => CLOCK_TIME.test(line)).length;
  if (bracketed * 2 >= lines.length && timed * 2 < lines.length) {
    const items = parseSimpleFormatText(lines.join('\n'), roleNames);
    const certain = timed === 0 && items.filter((item) => item.role).length * 2 >= items.length;
    return strict && !certain ? NO_FORMAT : { format: 'simple', strong: true, items };
  }
  if (!strict && lines.every(isNameLine)) {
    return { format: 'simple', strong: false, items: parseSimpleFormatText(lines.join('\n'), roleNames) };
  }
  return NO_FORMAT;
}

// ---------------------------------------------------------------------------
// The AI reader (Pro): limits both sides agree on
// ---------------------------------------------------------------------------

export const AGENDA_IMPORT_ENDPOINT = '/api/agenda/import';
/** Longest text the reader takes. A two-hour agenda with speech details is about 5,000 characters. */
export const AGENDA_TEXT_MAX = 20_000;
export const AGENDA_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** Most rows one read returns, and most roles it is told about. */
export const AGENDA_ITEMS_MAX = 60;
export const AGENDA_ROLES_MAX = 60;
export const AGENDA_NAME_MAX = 80;
export const AGENDA_ROLE_TEXT_MAX = 60;
/** A photo, or each band of one, is scaled down to this on its long edge before it is uploaded. */
export const AGENDA_IMAGE_MAX_EDGE = 1600;
/** Most pictures one read takes: a tall page is sent as up to three bands. */
export const AGENDA_IMAGES_MAX = 3;

/**
 * What an upload may be, by extension. `image` goes to a vision model;
 * `document` is converted to text first (Workers AI toMarkdown); `text` is
 * read as it is.
 */
export const AGENDA_FILE_TYPES = Object.freeze({
  png: { kind: 'image', mime: 'image/png' },
  jpg: { kind: 'image', mime: 'image/jpeg' },
  jpeg: { kind: 'image', mime: 'image/jpeg' },
  webp: { kind: 'image', mime: 'image/webp' },
  gif: { kind: 'image', mime: 'image/gif' },
  pdf: { kind: 'document', mime: 'application/pdf' },
  docx: { kind: 'document', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  xlsx: { kind: 'document', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  xls: { kind: 'document', mime: 'application/vnd.ms-excel' },
  ods: { kind: 'document', mime: 'application/vnd.oasis.opendocument.spreadsheet' },
  odt: { kind: 'document', mime: 'application/vnd.oasis.opendocument.text' },
  csv: { kind: 'text', mime: 'text/csv' },
  txt: { kind: 'text', mime: 'text/plain' },
});

/** The file picker's `accept`: any image (a phone offers its camera roll), and the documents by extension. */
export const AGENDA_FILE_ACCEPT = `image/*,${Object.entries(AGENDA_FILE_TYPES)
  .filter(([, type]) => type.kind !== 'image')
  .map(([extension]) => `.${extension}`)
  .join(',')}`;

const extensionOf = (name) => /\.([a-z0-9]{1,5})$/i.exec(String(name ?? ''))?.[1]?.toLowerCase() ?? '';

/**
 * The declared type of a file: `{extension, kind, mime}`, or null when it is
 * not one the reader takes. By extension first; a pasted screenshot has no
 * useful name, so an image MIME type counts too.
 *
 * @param {{name?: string, type?: string}} file
 */
export function agendaFileType(file) {
  const extension = extensionOf(file?.name);
  if (AGENDA_FILE_TYPES[extension]) return { extension, ...AGENDA_FILE_TYPES[extension] };
  const mime = String(file?.type ?? '').toLowerCase();
  const byMime = Object.entries(AGENDA_FILE_TYPES).find(([, type]) => type.kind === 'image' && type.mime === mime);
  return byMime ? { extension: byMime[0], ...byMime[1] } : null;
}

/**
 * Why a file cannot be sent, before sending it: 'unsupported', 'too_large', or
 * null when it can. The Worker checks again; this only saves the round trip.
 *
 * @param {{name?: string, type?: string, size?: number}} file
 * @returns {'unsupported'|'too_large'|null}
 */
export function agendaFileProblem(file) {
  if (!agendaFileType(file)) return 'unsupported';
  if (Number(file?.size) > AGENDA_FILE_MAX_BYTES) return 'too_large';
  return null;
}

/** What to tell the user for each way a read can fail. */
export const AGENDA_READ_MESSAGES = Object.freeze({
  signed_out: 'AI import needs you to be signed in.',
  upgrade_required: 'AI import is a Pro feature.',
  unreleased: 'AI import is not available yet.',
  invalid: 'That could not be read. Try a shorter agenda.',
  text_too_long: 'That is too long to read in one go. Paste only the part with the roles and names (20,000 characters at most).',
  too_large: 'That file is too large. The limit is 5 MB.',
  unsupported: "That file type can't be read. Use a PDF, a Word or Excel file, or a photo (PNG or JPEG).",
  no_text: 'That PDF is a scan with no text in it. Upload a photo or a screenshot of the page instead.',
  unreadable: 'That file could not be opened. Check it is not password-protected, or paste the agenda as text.',
  no_speakers: 'No speakers were found in that. Paste the agenda as text, or add the speakers by hand.',
  rate_limited: 'Too many reads in one minute. Wait a moment, then try again.',
  daily_limit: "You've reached today's AI import limit. It resets at midnight UTC.",
  unavailable: 'The AI reader is not available right now. Try again in a minute, or add the speakers by hand.',
});

/** The message for a failed read; never empty. */
export const agendaReadMessage = (reason) => AGENDA_READ_MESSAGES[reason] ?? AGENDA_READ_MESSAGES.unavailable;

function reasonFor(status, error) {
  if (status === 401) return 'signed_out';
  if (status === 402) return 'upgrade_required';
  if (status === 404) return 'unreleased';
  if (status === 413) return error === 'text_too_long' ? 'text_too_long' : 'too_large';
  if (status === 415) return 'unsupported';
  if (status === 422) return ['no_text', 'unreadable'].includes(error) ? error : 'no_speakers';
  if (status === 429) return error === 'daily_limit' ? 'daily_limit' : 'rate_limited';
  if (status === 400) return 'invalid';
  return 'unavailable';
}

const clean = (value, max) =>
  typeof value === 'string'
    ? value
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : '';

/**
 * Keep only what a row is made of. The Worker already does this to the model's
 * answer; doing it again here means a row never depends on that.
 *
 * @param {unknown} items
 * @returns {Array<{name: string, role: string|null, roleText: string, originalShortRole?: string}>}
 */
export function normalizeAgendaItems(items) {
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    const name = clean(item?.name, AGENDA_NAME_MAX);
    if (!name) continue;
    const role = clean(item?.role, AGENDA_ROLE_TEXT_MAX) || null;
    const roleText = clean(item?.roleText, AGENDA_ROLE_TEXT_MAX) || role || '';
    const originalShortRole = clean(item?.originalShortRole, AGENDA_ROLE_TEXT_MAX);
    out.push({ name, role, roleText, ...(originalShortRole && { originalShortRole }) });
    if (out.length >= AGENDA_ITEMS_MAX) break;
  }
  return out;
}

/**
 * Ask the Worker to read an agenda: a text no format matched, or an uploaded
 * photo or document.
 *
 * Never rejects. `ok: false` carries a `reason` (a key of AGENDA_READ_MESSAGES)
 * and, for a 402, the fresh entitlement the Worker answered with.
 *
 * @param {Object} options
 * @param {string} [options.text]
 * @param {Blob[]} [options.files] - sent instead of `text` when given: one document, or the
 *   pictures of one page (see prepareAgendaImages)
 * @param {boolean} [options.forceAi] - for a document: skip the format match and ask the model.
 *   The dialog sets it when the user has seen a format's read of the file and wants the AI's
 * @param {string[]} [options.roles] - the roles the user can pick; the reader sets no other
 * @param {Object<string, number[]>} [options.roleTimes] - those roles' times (see agendaReadRoleTimes),
 *   for the model to tell roles apart by length; only entries for a role in `roles` are sent
 * @param {() => string|null} [options.getToken] - the Zoom app's session token; the web app's cookie needs none
 * @param {typeof fetch} [options.fetchImpl]
 * @returns {Promise<{ok: true, items: Array, via: string, provider: string|null}
 *   | {ok: false, reason: string, status: number, entitlement: Object|null}>}
 */
export async function requestAgendaRead({ text, files, roles = [], roleTimes, forceAi = false, getToken, fetchImpl } = {}) {
  const token = getToken?.() ?? null;
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const roleList = (Array.isArray(roles) ? roles : []).slice(0, AGENDA_ROLES_MAX);
  const times = Object.fromEntries(
    roleList.filter((role) => Object.hasOwn(roleTimes ?? {}, role)).map((role) => [role, roleTimes[role]])
  );
  const timed = Object.keys(times).length > 0;
  const uploads = (Array.isArray(files) ? files : []).filter(Boolean).slice(0, AGENDA_IMAGES_MAX);

  let body;
  if (uploads.length > 0) {
    // No Content-Type of our own: the browser adds the multipart boundary.
    body = new FormData();
    for (const upload of uploads) body.append('file', upload, upload.name || 'agenda');
    body.append('roles', JSON.stringify(roleList));
    if (timed) body.append('roleTimes', JSON.stringify(times));
    if (forceAi) body.append('mode', 'ai');
  } else {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({ text: String(text ?? ''), roles: roleList, ...(timed && { roleTimes: times }) });
  }

  let response;
  try {
    response = await (fetchImpl ?? fetch)(AGENDA_IMPORT_ENDPOINT, {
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
    const items = normalizeAgendaItems(data?.items);
    if (items.length > 0) {
      return { ok: true, items, via: typeof data?.via === 'string' ? data.via : 'ai', provider: data?.provider ?? null };
    }
    return { ok: false, reason: 'no_speakers', status: response.status, entitlement: null };
  }
  return {
    ok: false,
    reason: reasonFor(response.status, data?.error),
    status: response.status,
    entitlement: data?.entitlement ?? null,
  };
}

/**
 * The roles a read may set: the user's list without Custom, which has no times
 * of its own to give a row.
 *
 * @param {string[]} roleNames
 */
export const agendaReadRoles = (roleNames) => (Array.isArray(roleNames) ? roleNames : []).filter((role) => role !== 'Custom');

/**
 * The times of the roles a read may set, by role name: `[green, yellow, red]`
 * in seconds, as the user set them in Edit Timing Rules.
 *
 * The reader shows them to the model beside each role. A role the user made has
 * nothing else to tell it apart ("1min Role" or "1-2min Role" for a one-minute
 * report), and an agenda usually gives each slot a length. Take a Break is
 * left out: its times count a break down (green at 60% of it), so they say
 * nothing about how long a slot runs. So is a role with no usable times. Those
 * go by their names alone.
 *
 * @param {string[]} roleNames - the roles the user can pick
 * @param {Object<string, {green: number, yellow: number, red: number}>} roleRules
 * @returns {Object<string, number[]>}
 */
export function agendaReadRoleTimes(roleNames, roleRules) {
  const entries = [];
  for (const role of agendaReadRoles(roleNames)) {
    if (role === BREAK_ROLE) continue;
    const rule = Object.hasOwn(roleRules ?? {}, role) ? roleRules[role] : null;
    const times = [rule?.green, rule?.yellow, rule?.red];
    const usable =
      times.every((time) => typeof time === 'number' && Number.isFinite(time) && time >= 0) &&
      times[0] <= times[1] &&
      times[1] <= times[2] &&
      times[2] > 0;
    if (usable) entries.push([role, times]);
  }
  return Object.fromEntries(entries);
}

/**
 * A read as the import dialog makes it: a photo is scaled down and, when it is
 * tall, cut into bands first; a file the reader cannot take is refused before
 * it is sent; and a failure comes back with the `message` to show. A 402 also
 * records the Worker's fresh entitlement, so the Pro controls lock from then on.
 *
 * Never rejects.
 *
 * @param {Object} options - `text` or one `file`; `roles`, `roleTimes`, `forceAi`, `getToken`, `fetchImpl` as requestAgendaRead
 * @param {(file: Blob) => Promise<Blob[]>} [options.prepare] - injectable for tests
 */
export async function readAgendaForImport({ text, file, roles, roleTimes, forceAi, getToken, fetchImpl, prepare = prepareAgendaImages } = {}) {
  const refused = (reason) => ({ ok: false, reason, status: 0, entitlement: null, message: agendaReadMessage(reason) });
  let files = file ? [file] : null;
  if (!file && String(text ?? '').length > AGENDA_TEXT_MAX) return refused('text_too_long');
  if (file) {
    // Any image is worth a try: WebKit decodes a HEIC photo, and it leaves here as JPEGs.
    if (String(file.type ?? '').startsWith('image/') || agendaFileType(file)?.kind === 'image') {
      files = await prepare(file);
    }
    const problem =
      files.map(agendaFileProblem).find(Boolean) ??
      (files.reduce((total, each) => total + (Number(each.size) || 0), 0) > AGENDA_FILE_MAX_BYTES ? 'too_large' : null);
    if (problem) return refused(problem);
  }
  const result = await requestAgendaRead({ text, files, roles, roleTimes, forceAi, getToken, fetchImpl });
  if (result.ok) return result;
  if (result.reason === 'upgrade_required' && result.entitlement) setEntitlement(result.entitlement);
  return { ...result, message: agendaReadMessage(result.reason) };
}

/**
 * How a picture is cut before it is uploaded: `[top, height]` per band, as
 * fractions of its height.
 *
 * A vision model looks at a picture through a fixed, small number of tokens, so
 * a whole page of small print comes out blurred and rows get mixed up (seen
 * live: the wrong name on the General Evaluator's row). Bands that overlap
 * give it two or three looks at about twice the detail. A wide picture stays
 * whole: cutting a table left from right would part each role from its name.
 *
 * @param {number} width
 * @param {number} height
 * @returns {Array<[number, number]>}
 */
export function agendaImageBands(width, height) {
  const ratio = width > 0 ? height / width : 1;
  if (ratio > 2.3) return [[0, 0.4], [0.3, 0.4], [0.6, 0.4]];
  if (ratio > 1.15) return [[0, 0.58], [0.42, 0.58]];
  return [[0, 1]];
}

/**
 * A photo as the pictures to upload: scaled down (a phone photo is several
 * megabytes, and the model reads it no better than a 1600 px copy) and, when it
 * is tall, cut into overlapping bands (agendaImageBands), each a JPEG.
 *
 * Returns the file alone when it is already small and needs no cutting, or
 * when it cannot be decoded here (the Worker then says so, if it cannot read it
 * either). Never rejects.
 *
 * @param {Blob} file
 * @param {Object} [deps] - injectable for tests
 * @param {(file: Blob) => Promise<{width: number, height: number, close?: () => void}>} [deps.decode]
 * @param {(width: number, height: number) => HTMLCanvasElement} [deps.makeCanvas]
 * @returns {Promise<Blob[]>}
 */
export async function prepareAgendaImages(file, { decode, makeCanvas, maxEdge = AGENDA_IMAGE_MAX_EDGE, quality = 0.85 } = {}) {
  let picture = null;
  try {
    picture = await (decode ?? decodeImage)(file);
    const { width, height } = picture;
    if (!width || !height) return [file];
    const bands = agendaImageBands(width, height);
    const alreadyFine =
      bands.length === 1 && Math.max(width, height) <= maxEdge && file.size <= 1024 * 1024 && /^image\/(jpeg|png|webp)$/.test(file.type);
    if (alreadyFine) return [file];
    const out = [];
    for (const [index, [top, share]] of bands.entries()) {
      const sourceTop = Math.round(height * top);
      const sourceHeight = Math.min(height - sourceTop, Math.round(height * share));
      const scale = Math.min(1, maxEdge / Math.max(width, sourceHeight));
      const bandWidth = Math.max(1, Math.round(width * scale));
      const bandHeight = Math.max(1, Math.round(sourceHeight * scale));
      const canvas = makeCanvas
        ? makeCanvas(bandWidth, bandHeight)
        : Object.assign(document.createElement('canvas'), { width: bandWidth, height: bandHeight });
      const context = canvas.getContext('2d');
      // A transparent PNG would turn black as a JPEG.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, bandWidth, bandHeight);
      context.drawImage(picture, 0, sourceTop, width, sourceHeight, 0, 0, bandWidth, bandHeight);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (!blob) return [file];
      out.push(new File([blob], bands.length > 1 ? `agenda-${index + 1}.jpg` : 'agenda.jpg', { type: 'image/jpeg' }));
    }
    return out;
  } catch {
    return [file];
  } finally {
    // A decoded 48-megapixel photo is hundreds of megabytes until it is let go.
    picture?.close?.();
  }
}

/** createImageBitmap where it exists; an <img> elsewhere (older WebKit in the Zoom client). */
async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file);
    } catch {
      // Fall through to <img>, which decodes some types createImageBitmap refuses.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = url;
    });
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}
