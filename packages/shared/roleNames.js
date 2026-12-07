import { BREAK_ROLE } from './timingRules.js';

/**
 * A role name as it is compared: its letters and digits, lower case, with
 * nothing between them. Case, spaces and punctuation do not matter, and
 * neither does whether the words are written apart: "Ah Counter",
 * "ah-counter", "AH+COUNTER" and "AhCounter" are one name.
 *
 * The letters and digits themselves do matter. A misspelling, a missing word
 * or an extra one is another name, for the user to resolve and not for us to
 * guess (#91). So are two numbers written apart: "1-2min" (one to two) keeps a
 * mark between its numbers and is not "12min".
 */
export function roleKey(text) {
  const lower = String(text ?? '').toLowerCase();
  return lower.replace(/[^\p{L}\p{N}]+/gu, (gap, at) => {
    const before = lower[at - 1];
    const after = lower[at + gap.length];
    return before >= '0' && before <= '9' && after >= '0' && after <= '9' ? '-' : '';
  });
}

/**
 * Returns the role in `roleNames` that `text` names (see roleKey), or null.
 * The first match in list order wins. The list is the roles the user can pick
 * now: nothing here knows a default role from one the user made.
 */
export function findRoleByName(text, roleNames) {
  const key = roleKey(text);
  if (!key || !Array.isArray(roleNames)) return null;
  return roleNames.find((name) => name && roleKey(name) === key) ?? null;
}

/**
 * findRoleByName for many texts against one list: each name's key is worked
 * out once, not once per text. `roleFinder(roleNames)(text)` answers as
 * `findRoleByName(text, roleNames)` does.
 */
export function roleFinder(roleNames) {
  const byKey = new Map();
  for (const name of Array.isArray(roleNames) ? roleNames : []) {
    const key = name ? roleKey(name) : '';
    if (key && !byKey.has(key)) byKey.set(key, name);
  }
  return (text) => byKey.get(roleKey(text)) ?? null;
}

/**
 * Whether an agenda row has to have its role picked before it can be timed:
 * its role is not one the user can pick (an import that matched nothing, a row
 * saved before #91 as 'Table Topics', or a role removed since). Completed rows
 * are history, and a break carries its own rules, so neither is flagged.
 */
export function agendaItemNeedsRole(item, roleNames) {
  if (!item || item.completed || item.role === BREAK_ROLE) return false;
  return !(Array.isArray(roleNames) && roleNames.includes(item.role));
}
