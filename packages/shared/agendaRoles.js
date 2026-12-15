import { BREAK_ROLE, DEFAULT_CUSTOM_RULES } from './timingRules.js';
import { roleFinder, roleKey } from './roleNames.js';
import { AGENDA_ROLES_MAX, AGENDA_ROLE_TEXT_MAX, cleanSlotLength } from './agendaImport.js';
import { defaultGraceFor, formatRoleTime, parseRoleTime, rangeToRules, roleTimesProblem } from './roleListText.js';
import { isCountedSlot } from './agendaReader.js';

/**
 * Create these roles (#241, AC-21 to AC-26).
 *
 * An imported agenda names roles in its own words, and a row whose role is
 * not one of the user's is highlighted "Pick a role…" (#91). When the user
 * simply lacks that role, they can create it from the import (or from the
 * Agenda tab): this module works out which roles to offer, with what times,
 * and checks the user's choices before anything is created.
 *
 *  - rolesToCreate: one entry per role name the rows give (by roleKey, so
 *    "Ah Counter" twice is one role used by two rows), in agenda order, timed
 *    by the slot's length when the agenda gives one (rangeToRules, the rule
 *    of the simple format) and by the Custom defaults otherwise, marked to
 *    check. Every entry starts unticked: each role is created on purpose.
 *  - checkRolesToCreate: the checks Save runs on the ticked entries, and the
 *    roles to add when they pass.
 *
 * Nothing here needs the AI: the names come from the read the review already
 * holds. Nothing here writes anything either; each app adds the roles.
 */

const BREAK_KEY = roleKey(BREAK_ROLE);
const clean = (text) => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '');

/**
 * A slot's length as the panel shows it: "2–3 min" when both ends are whole
 * minutes, else "1:30–2:00".
 *
 * @param {{min: number, max: number}} length - seconds
 * @returns {string}
 */
export function formatSlotLength({ min, max }) {
  if (min % 60 === 0 && max % 60 === 0) return `${min / 60}–${max / 60} min`;
  return `${formatRoleTime(min)}–${formatRoleTime(max)}`;
}

/**
 * @typedef {Object} RoleToCreate
 * @property {string} key - roleKey of the name the agenda wrote
 * @property {string} written - the role as the agenda first wrote it
 * @property {string} name - the name to create it under (the user may edit it)
 * @property {number} uses - how many rows name it
 * @property {number[]} rows - where those rows are in the list given
 * @property {string} green - m:ss, as the panel's fields hold it
 * @property {string} yellow
 * @property {string} red
 * @property {string|null} from - the slot's length as the agenda gave it ("2–3 min"); null: the Custom defaults, to check
 * @property {boolean} ticked - always false to start with
 */

/**
 * The roles the rows name that the user does not have.
 *
 * Left out: a row with no role text, a role the user has (by roleKey), the
 * break, and a counted slot ("1st Speaker", "Speaker 2"): the count names
 * the slot, not a role, and a speech's role is one to pick. At most
 * AGENDA_ROLES_MAX entries.
 *
 * @param {Array<{roleText?: string, slotLength?: {min: number, max: number}|null}>} rows -
 *   the rows that need a role, as the agenda wrote each one's role
 * @param {string[]} [roleNames] - the user's roles
 * @returns {RoleToCreate[]}
 */
export function rolesToCreate(rows, roleNames = []) {
  const mine = roleFinder(roleNames);
  const byKey = new Map();
  const found = [];
  (Array.isArray(rows) ? rows : []).forEach((row, index) => {
    const written = clean(row?.roleText);
    const key = roleKey(written);
    if (!key || key === BREAK_KEY || mine(written) || isCountedSlot(written)) return;
    let entry = byKey.get(key);
    if (!entry) {
      if (found.length >= AGENDA_ROLES_MAX) return;
      entry = { key, written, uses: 0, rows: [], length: null };
      byKey.set(key, entry);
      found.push(entry);
    }
    entry.uses += 1;
    entry.rows.push(index);
    entry.length = entry.length ?? cleanSlotLength(row?.slotLength);
  });
  return found.map(({ length, ...entry }) => {
    const rules = length ? rangeToRules(length.min, length.max) : DEFAULT_CUSTOM_RULES;
    return {
      ...entry,
      name: entry.written,
      green: formatRoleTime(rules.green),
      yellow: formatRoleTime(rules.yellow),
      red: formatRoleTime(rules.red),
      from: length ? formatSlotLength(length) : null,
      ticked: false,
    };
  });
}

/**
 * @typedef {Object} RoleCheck
 * @property {Array<{field: 'name'|'times', message: string}|null>} errors - one per entry; null when it passes or is not ticked
 * @property {Array<{written: string, name: string, rows: number[], rules: {green: number, yellow: number, red: number, graceAfterRed: number}}>} roles -
 *   the ticked entries that pass, ready to add
 * @property {number} ticked
 * @property {boolean} ready - at least one is ticked, and every ticked one passes
 */

/**
 * The checks Save runs in the rules editor, on the ticked entries: a name
 * (at most AGENDA_ROLE_TEXT_MAX characters, not the break, not one the user
 * has, not one another ticked entry has), times in m:ss (or with a unit)
 * that rise from green above 0:00 to red. A role created here gets the grace
 * after red a role of its name has by default (defaultGraceFor).
 *
 * @param {RoleToCreate[]} rows - as rolesToCreate made them, after the user's edits
 * @param {string[]} [roleNames]
 * @returns {RoleCheck}
 */
export function checkRolesToCreate(rows, roleNames = []) {
  const mine = roleFinder(roleNames);
  const list = Array.isArray(rows) ? rows : [];
  const seen = new Set();
  const roles = [];
  const errors = list.map((row) => {
    if (!row?.ticked) return null;
    const fail = (field, message) => ({ field, message });
    const name = clean(row.name);
    const key = roleKey(name);
    if (!key) return fail('name', 'Give the role a name.');
    if (name.length > AGENDA_ROLE_TEXT_MAX) return fail('name', `A role name can be at most ${AGENDA_ROLE_TEXT_MAX} characters.`);
    if (key === BREAK_KEY) return fail('name', 'Break is set by its length on the Live tab.');
    if (mine(name)) return fail('name', 'You already have a role with this name.');
    if (seen.has(key)) return fail('name', 'Another ticked role has this name.');
    seen.add(key);
    const [green, yellow, red] = [row.green, row.yellow, row.red].map((time) => parseRoleTime(clean(String(time ?? ''))));
    if (green === null || yellow === null || red === null) return fail('times', 'Write each time as m:ss, like 1:30.');
    const problem = roleTimesProblem({ green, yellow, red });
    if (problem) return fail('times', problem);
    roles.push({
      written: row.written,
      name,
      rows: Array.isArray(row.rows) ? row.rows : [],
      rules: { green, yellow, red, graceAfterRed: defaultGraceFor(name) },
    });
    return null;
  });
  const ticked = list.filter((row) => row?.ticked).length;
  return { errors, roles, ticked, ready: ticked > 0 && errors.every((error) => !error) };
}
