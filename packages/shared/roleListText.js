import { BREAK_ROLE, DEFAULT_CUSTOM_RULES, DEFAULT_ROLE_RULES, getDefaultGraceAfterRed } from './timingRules.js';
import { roleKey } from './roleNames.js';
import { AGENDA_ROLES_MAX, AGENDA_ROLE_TEXT_MAX } from './agendaImport.js';

/**
 * Roles as text (#241): the simple format Bulk edit roles writes and reads.
 *
 * One role per line: its name, a colon, then green / yellow / red.
 *
 *   Ah Counter: 1:00 / 1:30 / 2:00
 *   Table Topics Speech: 1–2 min
 *   Standard Speech: 5:00 / 6:00 / 7:00 + 0:30
 *
 * A range stands for the three times (rangeToRules), and "+ time" at the end
 * sets the grace after red. Blank lines and "# comments" are skipped, except a
 * line for a role of the user's whose own name starts with "#" (readRoleList).
 *
 * Text in this format is read here, on the device and for free. Any other
 * text goes to the AI reader (rolesImport.js, Pro), and only when the user
 * asks. The Worker imports this module too: to know an uploaded document in
 * this format without calling a model, and to turn a range the model found
 * into times by the same rule. So nothing here may touch the DOM.
 */

/** No role runs longer than a day: a time past this is a slip of the keyboard. */
export const ROLE_TIME_MAX_SECONDS = 24 * 60 * 60;
/** The line the dialog shows to say what the format looks like. */
export const ROLE_LIST_EXAMPLE = 'Ah Counter: 1:00 / 1:30 / 2:00';

/**
 * No times part is longer than this ("1 hour 30 minutes 15 seconds / ..."
 * three times over with a grace is about 110). A line is split at each of its
 * colons in turn, so checking this first keeps a long line of colons quick.
 */
const TIMES_TEXT_MAX = 200;

const NUMBER = '(\\d+(?:\\.\\d+)?)';
const HOURS = 'hours?|hrs?|h';
const MINUTES = 'minutes?|mins?|m';
const SECONDS = 'seconds?|secs?|s';
const UNIT_SECONDS = { h: 3600, m: 60, s: 1 };

const H_MM_SS = /^(\d+):([0-5]\d):([0-5]\d)$/;
// "5:00 min" is how an agenda writes a length; the minutes word adds nothing to m:ss.
const M_SS = new RegExp(`^(\\d+):([0-5]\\d)(?:\\s*(?:${MINUTES}))?$`, 'i');
// "1h", "1.5 min", "90 seconds", "1 m 30 s", "1min30s": each part with its own unit, largest first.
const WITH_UNITS = new RegExp(
  `^(?:${NUMBER}\\s*(?:${HOURS}))?\\s*(?:${NUMBER}\\s*(?:${MINUTES}))?\\s*(?:${NUMBER}\\s*(?:${SECONDS}))?$`,
  'i'
);
const BARE = /^\d+(?:\.\d+)?$/;
// A last time written as one number and its unit lends that unit to the bare numbers before it.
const UNIT_AT_END = new RegExp(`^\\d+(?:\\.\\d+)?\\s*(${HOURS}|${MINUTES}|${SECONDS})$`, 'i');
// The marks between two ends of a range. No unit word has "to" in it, so it can only be the range's.
const RANGE_MARK = /\s*(?:[-–—]|to)\s*/i;
const LIST_MARK = /[/,|]/;
// "# Speeches", "##" and "#" are comments; "#1 Speech: ..." is a role. A role
// the user named "# Speeches" is the one exception (see readRoleList).
const COMMENT = /^#(?:\s|#|$)/;

const FORMAT_MESSAGE = `Not in the format. Write it like: ${ROLE_LIST_EXAMPLE}`;
const BREAK_KEY = roleKey(BREAK_ROLE);

/**
 * How two role names are compared: by roleKey, so "ah-counter" is "Ah Counter".
 * A name with no letters or digits ("?", an emoji) has no key, so it goes by
 * how it is written rather than matching every other such name.
 */
const nameKey = (name) => roleKey(name) || name;
const isBreakName = (name) => roleKey(name) === BREAK_KEY;
const cleanName = (name) => (typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '');
const isTime = (value) => typeof value === 'number' && Number.isFinite(value);
const isTempId = (id) => typeof id === 'string' && id.startsWith('__new_');

/**
 * The grace after red a role has when none is written: a built-in's own
 * (Custom's is 15 s), else the default for a role of that name
 * (getDefaultGraceAfterRed). Custom is why it is not getDefaultGraceAfterRed
 * alone: that says 30 s for it, so the pre-fill would write "+ 0:15" on the
 * default list. formatRoleList and diffRoleList both go by this, so the
 * pre-fill always reads back as no change.
 *
 * @param {string} name - the role's name as the editor spells it
 * @returns {number} seconds
 */
export function defaultGraceFor(name) {
  const builtIn = typeof name === 'string' && Object.hasOwn(DEFAULT_ROLE_RULES, name) ? DEFAULT_ROLE_RULES[name].graceAfterRed : null;
  return isTime(builtIn) ? builtIn : getDefaultGraceAfterRed(name);
}

/**
 * Seconds as the format writes them: 30 -> "0:30", 420 -> "7:00",
 * 3725 -> "1:02:05". Anything that is not a time is "0:00".
 *
 * @param {number} seconds
 * @returns {string}
 */
export function formatRoleTime(seconds) {
  const total = isTime(seconds) && seconds >= 0 ? Math.round(seconds) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}` : `${minutes}:${secs}`;
}

/**
 * One time in seconds, or null when the text is not one.
 *
 * Takes m:ss ("0:30", "12:05", "5:00 min"), h:mm:ss ("1:00:00"), and numbers
 * with their units ("90s", "90 seconds", "1.5 min", "1 m 30 s", "1min30s",
 * "1 hour"), any case. A bare number ("5") says no unit, so it is a time only
 * when `unit` gives one: a list lends its last unit to the numbers before it
 * ("5 / 6 / 7 min"). Rounded to whole seconds; never negative.
 *
 * @param {string} text
 * @param {'s'|'m'|'h'|null} [unit]
 * @returns {number|null}
 */
export function parseRoleTime(text, unit = null) {
  const value = String(text ?? '').trim();
  if (!value) return null;
  let seconds = null;
  let match;
  if ((match = H_MM_SS.exec(value))) {
    seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  } else if ((match = M_SS.exec(value))) {
    seconds = Number(match[1]) * 60 + Number(match[2]);
  } else if ((match = WITH_UNITS.exec(value)) && (match[1] || match[2] || match[3])) {
    seconds = Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  } else if (BARE.test(value) && Object.hasOwn(UNIT_SECONDS, unit ?? '')) {
    seconds = Number(value) * UNIT_SECONDS[unit];
  }
  if (seconds === null) return null;
  const rounded = Math.round(seconds);
  return Number.isFinite(rounded) ? rounded : null;
}

/**
 * The range rule (AC-9), the one place it lives: green at the low end, red at
 * the high end, yellow halfway, in whole seconds. It is how every built-in is
 * set (Table Topics 1–2 min is 1:00 / 1:30 / 2:00), and both a range typed in
 * the format and a range the AI reader found go through it.
 *
 * Does not check the ends; the callers do.
 *
 * @param {number} min - seconds
 * @param {number} max - seconds
 * @returns {{green: number, yellow: number, red: number}}
 */
export function rangeToRules(min, max) {
  return { green: Math.round(min), yellow: Math.round((min + max) / 2), red: Math.round(max) };
}

/** Three times set apart by "/", "," or "|", or the two ends of a range; else null. */
function parseTimeList(text) {
  const listed = LIST_MARK.test(text);
  const parts = text.split(listed ? LIST_MARK : RANGE_MARK).map((part) => part.trim());
  if (parts.length !== (listed ? 3 : 2)) return null;
  const unitWord = UNIT_AT_END.exec(parts[parts.length - 1])?.[1];
  const unit = unitWord ? unitWord[0].toLowerCase() : null;
  const seconds = parts.map((part) => parseRoleTime(part, unit));
  if (seconds.includes(null)) return null;
  return listed ? { green: seconds[0], yellow: seconds[1], red: seconds[2] } : rangeToRules(seconds[0], seconds[1]);
}

// A slot's length ends in its unit: "2-3 min", "4:00-6:00 min", "90s-2min".
const SLOT_UNIT_END = new RegExp(`(?:\\d|\\s)(?:${MINUTES}|${SECONDS})$`, 'i');
/** No agenda writes a slot's length longer than this ("1 hour 30 minutes to 2 hours"). */
const SLOT_TEXT_MAX = 40;

/**
 * How long an agenda gives a slot, as the two ends of a range in seconds, or
 * null. "2-3 min", "(4:00-6:00 min)", "1 to 2 minutes", "90s-2min": a range
 * that ends in its unit, in brackets or not.
 *
 * The unit is required: a schedule's "7:05-7:10" is two clock times, not a
 * slot of five seconds. A single length ("3 min") is no range and gives no
 * times either; nothing here guesses the green and yellow of a slot from its
 * red. Create these roles (agendaRoles.js) turns a range into times by the
 * same rule as the format (rangeToRules).
 *
 * @param {string} text
 * @returns {{min: number, max: number}|null}
 */
export function parseSlotLength(text) {
  let value = String(text ?? '').trim();
  if (!value || value.length > SLOT_TEXT_MAX) return null;
  if (value.startsWith('(') && value.endsWith(')')) value = value.slice(1, -1).trim();
  value = value.replace(/\.$/, '');
  if (!SLOT_UNIT_END.test(value) || LIST_MARK.test(value) || value.includes('+')) return null;
  const times = parseTimeList(value);
  if (!times) return null;
  const { green: min, red: max } = times;
  return min >= 1 && max > min && max <= ROLE_TIME_MAX_SECONDS ? { min, max } : null;
}

/**
 * The times part of a line, everything after the name's colon:
 * "0:30 / 0:45 / 1:00", "5 / 6 / 7 min", "1–2 min", "1 to 2 minutes",
 * "1:00-2:00", "90s-2min", each with an optional "+ 0:30" grace at the end.
 *
 * Exactly three times or a two-ended range. Anything else (two times, four,
 * words after the times, bare numbers with no unit) is not the format: null.
 * The times are not checked against each other here; readRoleList does that.
 *
 * @param {string} text
 * @returns {{green: number, yellow: number, red: number, graceAfterRed: number|null}|null}
 *   graceAfterRed is null when the text gives none
 */
export function parseRoleTimes(text) {
  const value = String(text ?? '').trim();
  if (!value || value.length > TIMES_TEXT_MAX) return null;
  const [list, grace, ...more] = value.split('+');
  if (more.length > 0) return null;
  let graceAfterRed = null;
  if (grace !== undefined) {
    graceAfterRed = parseRoleTime(grace);
    if (graceAfterRed === null) return null;
  }
  const times = parseTimeList(list.trim());
  return times && { ...times, graceAfterRed };
}

/**
 * One line of the format as its name and times, or null when it is not one.
 *
 * The name ends at a colon, and times have colons too, so each colon is tried
 * from the left: the first whose right side is a times part and whose left
 * side is not empty wins. "Speech: Level 1: 5:00 / 6:00 / 7:00" is the role
 * "Speech: Level 1".
 *
 * @param {string} line
 * @returns {{name: string, times: {green: number, yellow: number, red: number, graceAfterRed: number|null}}|null}
 */
export function parseRoleLine(line) {
  const text = String(line ?? '').trim();
  for (let at = text.indexOf(':'); at >= 0; at = text.indexOf(':', at + 1)) {
    if (text.length - at - 1 > TIMES_TEXT_MAX) continue;
    const times = parseRoleTimes(text.slice(at + 1));
    if (!times) continue;
    const name = cleanName(text.slice(0, at));
    if (name) return { name, times };
  }
  return null;
}

/**
 * Why a role's times cannot be used, or null. The checks Save runs in the
 * rules editor, in words; Create these roles (agendaRoles.js) runs them too.
 *
 * @param {{green: number, yellow: number, red: number, graceAfterRed?: number|null}} times - seconds
 * @returns {string|null}
 */
export function roleTimesProblem({ green, yellow, red, graceAfterRed = null }) {
  if (!(green > 0)) return 'Green must be more than 0:00.';
  if (!(yellow > green)) return 'Yellow must be after green.';
  if (!(red > yellow)) return 'Red must be after yellow.';
  if (red > ROLE_TIME_MAX_SECONDS) return 'A time can be at most 24 hours.';
  if (graceAfterRed !== null && graceAfterRed > ROLE_TIME_MAX_SECONDS) return 'Grace can be at most 24 hours.';
  return null;
}

/** A lookup of the role a name means among `names` (see nameKey); the first in list order wins. */
function finderOf(names) {
  const byKey = new Map();
  for (const name of names) {
    const key = name ? nameKey(name) : '';
    if (key && !byKey.has(key)) byKey.set(key, name);
  }
  return (text) => byKey.get(nameKey(text)) ?? null;
}

/**
 * Read a text in the format, every line of it.
 *
 * Blank lines and comments ("# Speeches") are skipped. A comment that reads as
 * a line for one of `roleNames` whose own name starts with "#" is that role's
 * line instead: the pre-fill writes such a role as "# Speeches: ...", and it
 * has to read back. "# Ah Counter: ..." stays a comment, a line put out of use,
 * since the user's "Ah Counter" has no "#".
 *
 * Every other line is content, and each content line in the format becomes a
 * row, even one with an error, so the dialog can point at it. A line carries
 * at most one error, the first that applies of: not in the format, a new
 * role's name too long, the break, its times, a role already on an earlier
 * line (by roleKey), past the last role allowed.
 *
 * The limits are for what the text adds. A role the user already has keeps
 * its name however long it is, and a user with more than 60 roles may list
 * them all: the editor allowed both, and the pre-fill must read back (AC-3).
 *
 * `recognised` says the whole text is in the format: then the dialog reviews
 * it here, with no request to the Worker. Errors still stop the review.
 *
 * @param {string} text
 * @param {string[]} [roleNames] - the editor's roles, to tell each row which it edits
 * @returns {{
 *   recognised: boolean,
 *   contentLines: number,
 *   formatLines: number,
 *   rows: Array<{line: number, name: string, existing: string|null, green: number, yellow: number, red: number, graceAfterRed: number|null}>,
 *   errors: Array<{line: number, text: string, code: 'format'|'name'|'break'|'times'|'duplicate'|'too_many', message: string}>,
 * }}
 */
export function readRoleList(text, roleNames = []) {
  const names = Array.isArray(roleNames) ? roleNames : [];
  const existingOf = finderOf(names);
  // The user's roles named with a leading "#", whose lines look like comments.
  const hashKeys = new Set(names.map(cleanName).filter((name) => name.startsWith('#')).map((name) => nameKey(name)));
  const maxRoles = Math.max(AGENDA_ROLES_MAX, names.length);
  const rows = [];
  const errors = [];
  const firstLineOf = new Map();
  let contentLines = 0;

  String(text ?? '')
    .split(/\r\n|\r|\n/)
    .forEach((raw, index) => {
      const line = index + 1;
      const written = raw.trim();
      if (!written) return;
      const read = parseRoleLine(written);
      // A comment, unless it is the line of one of those roles.
      if (COMMENT.test(written) && !(read?.name.startsWith('#') && hashKeys.has(nameKey(read.name)))) return;
      contentLines += 1;
      const fail = (code, message) => errors.push({ line, text: written, code, message });

      if (!read) {
        fail('format', FORMAT_MESSAGE);
        return;
      }
      const { name, times } = read;
      const existing = existingOf(name);
      rows.push({ line, name, existing, ...times });

      const key = nameKey(name);
      const earlier = firstLineOf.get(key);
      if (earlier === undefined) firstLineOf.set(key, line);

      const badTimes = roleTimesProblem(times);
      if (existing === null && name.length > AGENDA_ROLE_TEXT_MAX) fail('name', `A role name can be at most ${AGENDA_ROLE_TEXT_MAX} characters.`);
      else if (isBreakName(name)) fail('break', 'Break is set by its length on the Live tab, not here.');
      else if (badTimes) fail('times', badTimes);
      else if (earlier !== undefined) fail('duplicate', `${name} is already on line ${earlier}.`);
      else if (rows.length > maxRoles) fail('too_many', `At most ${maxRoles} roles.`);
    });

  return {
    recognised: contentLines > 0 && rows.length === contentLines,
    contentLines,
    formatLines: rows.length,
    rows,
    errors,
  };
}

/**
 * Whether the dialog should point at the lines that are not in the format,
 * rather than say it does not know the text at all: at least half the content
 * lines are in the format.
 *
 * @param {{formatLines: number, contentLines: number}} read - from readRoleList
 * @returns {boolean}
 */
export function mostlyRoleList(read) {
  const formatLines = Number(read?.formatLines) || 0;
  return formatLines > 0 && formatLines * 2 >= (Number(read?.contentLines) || 0);
}

/**
 * The editor's roles as `[{name, rule}]` in its order: the break, names with
 * no rules and a second spelling of a name already listed are left out, as
 * the format leaves them out.
 */
function editorRoles(rules, order) {
  const out = [];
  const seen = new Set();
  for (const name of Array.isArray(order) ? order : []) {
    if (typeof name !== 'string' || !name.trim() || isBreakName(name)) continue;
    const rule = rules && Object.hasOwn(rules, name) ? rules[name] : null;
    const key = nameKey(name);
    if (!rule || seen.has(key)) continue;
    seen.add(key);
    out.push({ name, rule });
  }
  return out;
}

/** A role's times with its grace filled in, as the editor saves them. */
function effectiveRules(rule, name) {
  return {
    green: rule.green,
    yellow: rule.yellow,
    red: rule.red,
    graceAfterRed: isTime(rule.graceAfterRed) ? rule.graceAfterRed : defaultGraceFor(name),
  };
}

const sameRules = (a, b) => a.green === b.green && a.yellow === b.yellow && a.red === b.red && a.graceAfterRed === b.graceAfterRed;

/**
 * The editor's roles in the format: what Bulk edit roles opens with (AC-2).
 *
 * One line per name in `order` that has rules, in that order; the break and
 * empty names are left out. Grace is written only where it differs from the
 * role's default (defaultGraceFor), so reading the text back unchanged changes
 * nothing (AC-3).
 *
 * @param {Object<string, {green: number, yellow: number, red: number, graceAfterRed?: number}>} rules - by role name
 * @param {string[]} order - the names in the editor's order
 * @returns {string} lines ending in "\n"; '' for no roles
 */
export function formatRoleList(rules, order) {
  const lines = editorRoles(rules, order).map(({ name, rule }) => {
    const grace =
      isTime(rule.graceAfterRed) && rule.graceAfterRed !== defaultGraceFor(name) ? ` + ${formatRoleTime(rule.graceAfterRed)}` : '';
    return `${cleanName(name)}: ${formatRoleTime(rule.green)} / ${formatRoleTime(rule.yellow)} / ${formatRoleTime(rule.red)}${grace}`;
  });
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

/**
 * What applying rows would do to the editor's roles, for the review (AC-4,
 * AC-7, AC-8, AC-9).
 *
 * A row edits the role it names by roleKey, keeping the editor's spelling,
 * or adds one. With `source: 'format'` (the default) the text is the whole
 * list: a role it leaves out is removed, and a row with no grace means the
 * role's default grace (defaultGraceFor). With `source: 'ai'` the text only
 * adds and changes: nothing is removed, a row with no grace keeps the role's
 * own, and a row with no times leaves a role the user has as it is, or adds
 * a new one with the Custom defaults for the user to check (`checkTimes`).
 *
 * A row naming the break, or a role an earlier row already named, is passed over.
 *
 * @param {Object<string, Object>} rules - the editor's roles by name, as formatRoleList
 * @param {string[]} order - the editor's order of names
 * @param {Array<{name: string, green: number|null, yellow: number|null, red: number|null, graceAfterRed?: number|null}>} rows
 * @param {{source?: 'format'|'ai'}} [options]
 * @returns {{
 *   added: Array<{name: string, rules: {green: number, yellow: number, red: number, graceAfterRed: number}, checkTimes: boolean}>,
 *   changed: Array<{name: string, from: Object, to: Object}>,
 *   removed: Array<{name: string, rules: Object, builtIn: boolean}>,
 *   unchanged: number,
 * }} added in text order; changed and removed in the editor's order, each
 *   with all four times (grace filled in); unchanged counts the editor's
 *   roles that stay as they are
 */
export function diffRoleList(rules, order, rows, options = {}) {
  const fromAi = options?.source === 'ai';
  const current = editorRoles(rules, order);
  const ruleOf = new Map(current.map(({ name, rule }) => [name, rule]));
  const existingOf = finderOf(current.map(({ name }) => name));
  const named = new Set();
  const changes = new Map();
  const addedKeys = new Set();
  const added = [];

  for (const row of Array.isArray(rows) ? rows : []) {
    const name = cleanName(row?.name);
    if (!name || isBreakName(name)) continue;
    const timed = isTime(row.green) && isTime(row.yellow) && isTime(row.red);
    const grace = isTime(row.graceAfterRed) ? row.graceAfterRed : null;
    const existing = existingOf(name);

    if (existing) {
      if (named.has(existing)) continue;
      named.add(existing);
      if (!timed) continue;
      const from = effectiveRules(ruleOf.get(existing), existing);
      const to = {
        green: row.green,
        yellow: row.yellow,
        red: row.red,
        graceAfterRed: grace ?? (fromAi ? from.graceAfterRed : defaultGraceFor(existing)),
      };
      if (!sameRules(from, to)) changes.set(existing, { name: existing, from, to });
      continue;
    }

    const key = nameKey(name);
    if (addedKeys.has(key)) continue;
    addedKeys.add(key);
    added.push(
      timed
        ? { name, rules: { green: row.green, yellow: row.yellow, red: row.red, graceAfterRed: grace ?? defaultGraceFor(name) }, checkTimes: false }
        : { name, rules: { ...DEFAULT_CUSTOM_RULES, ...(grace !== null && { graceAfterRed: grace }) }, checkTimes: true }
    );
  }

  const changed = current.filter(({ name }) => changes.has(name)).map(({ name }) => changes.get(name));
  const removed = fromAi
    ? []
    : current
        .filter(({ name }) => !named.has(name))
        .map(({ name, rule }) => ({ name, rules: effectiveRules(rule, name), builtIn: Object.hasOwn(DEFAULT_ROLE_RULES, name) }));
  return { added, changed, removed, unchanged: current.length - changed.length - removed.length };
}

/**
 * Put a confirmed review (already cut down to the ticked rows) into the rules
 * editor's draft, as if each change were made by hand (AC-14). Nothing is
 * stored: Save does that, as it does today.
 *
 * - changed: the row's rules take the new times and grace;
 * - added: a new unsaved row (`__new_`), or, for a role taken out earlier in
 *   this edit, that role back with the new times;
 * - removed: an unsaved row goes; a saved role is listed in removedRoles,
 *   for Save to remove.
 *
 * Pure: returns new objects and never changes `state`.
 *
 * @param {{ids: string[], editedRules: Object, newRoleNames: Object<string, string>, removedRoles: string[]}} state -
 *   `ids` are the editor's rows in order: role names and '__new_' temp ids
 * @param {{added?: Array, changed?: Array, removed?: Array}} diff - from diffRoleList
 * @param {(index: number) => string} [newId] - a fresh temp id starting with '__new_'
 * @returns {{editedRules: Object, newRoleNames: Object<string, string>, removedRoles: string[]}}
 */
export function applyRoleListDiff(state, diff, newId = (index) => `__new_${Date.now()}_${index}`) {
  const ids = Array.isArray(state?.ids) ? state.ids : [];
  const typedNames = state?.newRoleNames ?? {};
  const editedRules = { ...(state?.editedRules ?? {}) };
  const newRoleNames = { ...typedNames };
  let removedRoles = Array.isArray(state?.removedRoles) ? [...state.removedRoles] : [];

  // A row's name: a saved role's id is its name; a new row goes by what was typed in it.
  const nameOfId = (id) => (isTempId(id) ? cleanName(typedNames[id]) : id);
  const idFor = (name) => ids.find((id) => nameOfId(id) && nameKey(nameOfId(id)) === nameKey(cleanName(name))) ?? null;

  for (const { name, to } of diff?.changed ?? []) {
    const id = idFor(name);
    if (id) editedRules[id] = { ...editedRules[id], ...to };
  }

  for (const { name } of diff?.removed ?? []) {
    const id = idFor(name);
    if (!id) continue;
    delete editedRules[id];
    if (isTempId(id)) delete newRoleNames[id];
    else if (!removedRoles.includes(id)) removedRoles.push(id);
  }

  (diff?.added ?? []).forEach(({ name, rules }, index) => {
    const takenOut = removedRoles.find((role) => nameKey(role) === nameKey(cleanName(name)));
    if (takenOut) {
      removedRoles = removedRoles.filter((role) => role !== takenOut);
      editedRules[takenOut] = { ...rules };
      return;
    }
    // A diff worked out against the list on screen never adds a name already
    // in it; if one does, edit that row rather than add a second of the name.
    const listed = idFor(name);
    if (listed && Object.hasOwn(editedRules, listed)) {
      editedRules[listed] = { ...editedRules[listed], ...rules };
      return;
    }
    const id = newId(index);
    editedRules[id] = { ...rules };
    newRoleNames[id] = cleanName(name);
  });

  return { editedRules, newRoleNames, removedRoles };
}
