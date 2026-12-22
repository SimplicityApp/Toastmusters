import { BREAK_ROLE } from './timingRules.js';
import { roleKey } from './roleNames.js';
import { parseSlotLength } from './roleListText.js';

/**
 * The one reader of a pasted agenda (#111, made one reader after #186).
 *
 * It does not ask what kind of agenda a text is. It looks for rows, each a
 * role and a name, in whatever way the text sets the two apart:
 *  - two cells on a line, by a tab or by two or more spaces, role first or
 *    name first ("1st Speaker <tab> Sarah Chen");
 *  - the role on one line and the name on the next;
 *  - one speaker per line, with the role in brackets ("Sarah Chen (Ice
 *    Breaker)") or set off by a dash, a colon, a bar, a comma or any other
 *    mark ("Sarah Chen - Ice Breaker", "Ice Breaker: Sarah Chen").
 *
 * A row's role is the role in the user's list that the agenda names (see
 * roleKey: the same letters and digits, however they are written). Nothing
 * else is mapped onto a role: "1st Speaker" is no role unless the user has one
 * called that, and no default role is treated differently from one the user
 * made. A row with no role keeps the agenda's wording, for the user to pick.
 *
 * The words below are roles the reader knows for roles, so that it can tell a
 * role line from a name. They find rows; they never give a row a role.
 *
 * A row with no role also keeps how long the agenda gives its slot, when it
 * says ("2-3 min" in brackets or in a time column), as `slotLength`: Create
 * these roles (agendaRoles.js, #241) times a new role by it.
 *
 * When the reader cannot tell the rows of a text (a schedule with clock
 * times, a table of more columns, prose), it claims nothing. The AI reader
 * (agendaImport.js, Pro) is the only other way a text is read.
 */

/**
 * No agenda row is this long. Every helper here is one pass over a line, but a
 * text is read line by line more than once, so a paste (or an uploaded file's
 * text, in the Worker) with a line beyond this is left for the AI reader.
 */
export const AGENDA_LINE_MAX = 2000;
/** A line of a plain list of names is no longer than this. */
const NAME_LINE_MAX = 60;
/** No role is worded longer than this. */
const ROLE_TEXT_MAX = 80;

// Roles the timer does not time. A row with one of them is left out, unless
// the user has a role of that name.
const UNTIMED = ['Toastmaster', 'Chairperson', 'Timer', 'Table Topics Master', 'Sergeant at Arms'];
// Other roles the reader knows for roles.
const KNOWN = ['General Evaluator', 'Grammarian', 'Toast', 'Moment of Humour', 'Moment of Humor', 'Moment of Reflection', 'Ah Counter', 'Public Speaking Tip'];
const UNTIMED_KEYS = new Set(UNTIMED.map(roleKey));
const KNOWN_KEYS = new Set(KNOWN.map(roleKey));

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)';
const DATE_LINE = new RegExp(`^\\d+\\s+${MONTH}`, 'i');
const USER_DATE_LINE = new RegExp(`^[a-z0-9]+\\s+\\d+\\s+${MONTH}`, 'i');
const TIME_RANGE = /\(\d+:\d+-\d+:\d+\s+min\)/i;
// A clock time ("7:05", "19.30") means a line of a schedule, not a row.
const CLOCK_TIME = /\d{1,2}[:.]\d{2}/;
// "1st ", "2nd ": the number a role is counted with.
const ORDINAL = /^\d+(?:st|nd|rd|th)\s+/i;
// "Speaker 1", "Evaluator #2": a slot, counted after its name.
const TRAILING_NUMBER = /^\p{L}[\p{L}\p{N} '&-]*\s#?\d{1,2}$/u;
// What follows the number of any other counted role: a few plain words, with
// no mark among them ("3rd Table Topics Speaker", not "1st Speaker: Alice").
const SLOT_WORDS = /^\p{L}[\p{L}\p{N} '&-]*$/u;
// A hyphen beside a space sets two parts apart ("1st Speaker - Sarah Chen"): no
// slot is worded with one. A hyphen inside a word ("Table-Topics") is the role's own.
const SPACED_HYPHEN = /\s-|-\s/;
// A length in brackets ("4-6 min", "5:00-7:00 min", "3 min"): not a role.
const LENGTH = /^\d+(?::\d+)?\s*(?:(?:-|–|—|to)\s*\d+(?::\d+)?\s*)?min(?:ute)?s?\.?$/i;
// A role with its slot's length after it, in one pair of brackets: "Grammarian, 2-3 min".
const ROLE_THEN_LENGTH = /^(.+?)[\s,;:–—-]+(\d+(?::\d+)?\s*(?:-|–|—|to)\s*\d+(?::\d+)?\s*min(?:ute)?s?\.?)$/i;
// Words of the lines that describe a speech, under its speaker's row.
const DETAIL_PHRASES = ['deliver a speech', 'present either', 'effective coaching', 'dynamic leadership', 'pathways', 'previous evaluators'];
const HEAD_ROLE = new Set(['role', 'roles', 'position']);
const HEAD_NAME = new Set(['name', 'names', 'presenter', 'member', 'who', 'person']);
const HEAD_OTHER = new Set(['cl', 'time', 'length', 'notes', 'duration', 'min', 'minutes']);
// The columns of those that may give a slot's length ("2-3 min"; a clock time is no length).
const HEAD_LENGTH = new Set(['time', 'length', 'duration', 'min', 'minutes']);
// Marks that set two parts of a line apart. A hyphen does only beside a space
// ("Cam-Ly" is a name), and so does a run of two or more spaces.
const SEPARATORS = new Set([':', '|', ';', ',', '/', '\\', '+', '*', '=', '<', '>', '~', '·', '•', '→', '–', '—', '[', ']', '{', '}', '(', ')', '\t']);
const isGap = (ch) => ch === ' ' || ch === '-' || SEPARATORS.has(ch);

const nothing = () => ({ ok: false, items: [], leftOut: 0, unused: 0 });

/**
 * Whether a line holds a Pathways project reference, "( ... #1 ... )": an
 * opening bracket, later a "#" and a digit, later a closing bracket.
 *
 * What /\(.*#\d+.*\)/ tests, in one pass. That pattern backtracks cubically
 * on a long line of brackets and hashes (2 s for 18 KB), and the Worker runs
 * this reader on uploaded files.
 */
export function hasProjectRef(line) {
  const open = line.indexOf('(');
  if (open < 0) return false;
  const hash = line.slice(open + 1).search(/#\d/);
  if (hash < 0) return false;
  return line.indexOf(')', open + 1 + hash + 2) >= 0;
}

/**
 * Whether a role is worded as a counted slot: "1st Speaker", "Speaker 1",
 * "Evaluator #2". The count says which slot, not which role, so Create these
 * roles (agendaRoles.js) never offers one as a role of its own.
 *
 * @param {string} text
 */
export function isCountedSlot(text) {
  const value = String(text ?? '').trim();
  return ORDINAL.test(value) || TRAILING_NUMBER.test(value);
}

/** The "(...)" groups of a line, each from a "(" to the next ")". One pass. */
function bracketGroups(line) {
  const groups = [];
  let from = 0;
  for (;;) {
    const open = line.indexOf('(', from);
    if (open < 0) break;
    const close = line.indexOf(')', open + 1);
    if (close < 0) break;
    groups.push({ open, close, text: line.slice(open + 1, close).trim() });
    from = close + 1;
  }
  return groups;
}

function withoutGroups(line, groups) {
  let out = '';
  let from = 0;
  for (const { open, close } of groups) {
    out += line.slice(from, open);
    from = close + 1;
  }
  return (out + line.slice(from)).trim();
}

/** A group that says how long, or which project: never the role. */
const isAside = (group) => LENGTH.test(group.text) || /#\d/.test(group.text);

/** A line cut into cells at each tab and each run of two or more spaces. One pass. */
function cellsOf(line) {
  const cells = [];
  let tab = false;
  let start = 0;
  let i = 0;
  const push = (end) => {
    const cell = line.slice(start, end).trim();
    if (cell) cells.push(cell);
  };
  while (i < line.length) {
    const ch = line[i];
    if (ch === '\t' || (ch === ' ' && line[i + 1] === ' ')) {
      let j = i;
      while (j < line.length && (line[j] === ' ' || line[j] === '\t')) {
        if (line[j] === '\t') tab = true;
        j += 1;
      }
      push(i);
      start = j;
      i = j;
    } else {
      i += 1;
    }
  }
  push(line.length);
  return { cells, tab };
}

/** The column of the roles and the column of the names, from a line that heads a table. */
function headerOf(cells) {
  if (cells.length < 2) return null;
  let role = -1;
  let name = -1;
  let length = -1;
  for (let i = 0; i < cells.length; i += 1) {
    const key = roleKey(cells[i]);
    if (HEAD_ROLE.has(key)) {
      if (role >= 0) return null;
      role = i;
    } else if (HEAD_NAME.has(key)) {
      if (name >= 0) return null;
      name = i;
    } else if (!HEAD_OTHER.has(key)) {
      return null;
    } else if (length < 0 && HEAD_LENGTH.has(key)) {
      length = i;
    }
  }
  return role >= 0 && name >= 0 ? { role, name, columns: cells.length, length } : null;
}

/**
 * What the reader knows about the user's roles, worked out once per text.
 *
 * `aliases` maps the wording of a role in this agenda to one of `roleNames`
 * the user made for it under another name (Create these roles, where the name
 * can be edited): "Ah-Counter report" read as the new "Ah Counter". An alias
 * to a role not in `roleNames` is ignored, and a role's own name wins.
 */
function roleBook(roleNames, aliases = null) {
  const byKey = new Map();
  const names = Array.isArray(roleNames) ? roleNames : [];
  for (const name of names) {
    const key = name ? roleKey(name) : '';
    if (key && !byKey.has(key)) byKey.set(key, name);
  }
  for (const [written, name] of Object.entries(aliases ?? {})) {
    const key = roleKey(written);
    if (key && !byKey.has(key) && names.includes(name)) byKey.set(key, name);
  }
  /** The role of the user's that a text names, or null. */
  const named = (text) => byKey.get(roleKey(text)) ?? null;
  /**
   * What says a text is a role and nothing else, or null:
   *  - 'named': one of the user's roles (not the break: that is nobody's role),
   *    unless it is a 'known' one: those read the same whether or not the user
   *    has them, so creating one from an agenda (Create these roles) cannot
   *    lose the person under it when the text is read again;
   *  - 'untimed': a role the timer does not time, with or without a number;
   *  - 'known': another role the reader knows, with or without a number;
   *  - 'signature': "1st Speaker", "2nd Evaluator", as a meeting-roles table
   *    counts them. No name is written this way;
   *  - 'slot': any other wording with its number, "3rd Table Topics Speaker",
   *    "Speaker 1".
   * The whole text, never a word in it: "Tim Timer" is a person.
   */
  const evidence = (text) => {
    if (!text || text.length > ROLE_TEXT_MAX) return null;
    const whole = byKey.get(roleKey(text));
    if (whole) {
      if (whole === BREAK_ROLE) return null;
      return KNOWN_KEYS.has(roleKey(text)) ? 'known' : 'named';
    }
    const rest = text.replace(ORDINAL, '');
    const key = rest === text ? roleKey(text) : roleKey(rest);
    if (UNTIMED_KEYS.has(key)) return 'untimed';
    if (KNOWN_KEYS.has(key)) return 'known';
    if (rest !== text) {
      if (key === 'speaker' || key === 'evaluator') return 'signature';
      return SLOT_WORDS.test(rest) && !SPACED_HYPHEN.test(rest) && rest.split(' ').length <= 6 ? 'slot' : null;
    }
    return TRAILING_NUMBER.test(text) && !SPACED_HYPHEN.test(text) && text.split(' ').length <= 6 ? 'slot' : null;
  };
  /** Whether a row with this role is left out: untimed, and no role of the user's has the name. */
  const untimed = (roleText) => !named(roleText) && UNTIMED_KEYS.has(roleKey(roleText.replace(ORDINAL, '')));
  // A slot's length is kept only on a row with no role: it is what a new role would be timed by.
  const item = (name, roleText, slotLength = null) => {
    const role = named(roleText);
    return { name, role, roleText, ...(!role && slotLength && { slotLength }) };
  };
  return { named, evidence, untimed, item };
}

/** The lines of a text that are not blank, each with what shape it has. */
function shapesOf(text, book) {
  const shapes = [];
  let gap = false;
  for (const raw of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    if (raw.length > AGENDA_LINE_MAX) return null;
    const line = raw.trim();
    if (!line) {
      gap = true;
      continue;
    }
    const { cells, tab } = cellsOf(line);
    const shape = { text: line, cells, tab, gapBefore: gap, header: null, first: null, last: null, whole: null, noise: false };
    gap = false;
    if (cells.length === 1) {
      // The lines printed above a table of meeting roles, and its head when a copy puts each cell on a line.
      const lower = line.toLowerCase();
      if (lower === 'actual meeting roles' || /^role\s+cl\s+presenter$/.test(lower)) {
        shape.noise = true;
        shape.header = lower === 'actual meeting roles' ? { role: 0, name: 1, columns: 0 } : { role: 0, name: 2, columns: 3 };
      } else if (line === 'Role' || line === 'CL' || line === 'Presenter') {
        shape.noise = true;
      } else {
        shape.whole = book.evidence(line);
      }
    } else {
      shape.header = headerOf(cells);
      if (shape.header) {
        shape.noise = true;
      } else {
        shape.first = book.evidence(cells[0]);
        shape.last = book.evidence(cells[cells.length - 1]);
      }
    }
    shapes.push(shape);
  }
  return shapes;
}

/** A clock time on a line, outside a length in brackets. */
function hasClockTime(line) {
  if (!CLOCK_TIME.test(line)) return false;
  const groups = bracketGroups(line).filter(isAside);
  return groups.length === 0 || CLOCK_TIME.test(withoutGroups(line, groups));
}

const describesSpeech = (line) => {
  const lower = line.toLowerCase();
  return DETAIL_PHRASES.some((phrase) => lower.includes(phrase));
};

/** A name cell: not a speech's details. */
const saneName = (name) => name.length < 100 && !hasProjectRef(name) && !TIME_RANGE.test(name) && !describesSpeech(name);

// ---------------------------------------------------------------------------
// A table of roles and names
// ---------------------------------------------------------------------------

/**
 * The role and the name of a line of cells, or null when it is not a row.
 * Which cell is the role: the one that is a role and nothing else; for a
 * tab-separated line that does not say, the side the rest of the table has its
 * roles on. Wide spaces alone are too often a slip of the keyboard to go by.
 */
function cellRow(shape, table) {
  const { cells } = shape;
  if (shape.noise || cells.length < 2) return null;
  let role;
  let name;
  if (cells.length === 2) {
    const first = Boolean(shape.first);
    const last = Boolean(shape.last);
    if (first !== last) [role, name] = first ? [0, 1] : [1, 0];
    else if (table.side && (shape.tab || first)) [role, name] = table.side === 'first' ? [0, 1] : [1, 0];
    else return null;
  } else if (table.header && table.header.columns === cells.length) {
    // More columns than role and name are read only under a line that names them ("Role  CL  Presenter").
    ({ role, name } = table.header);
  } else {
    return null;
  }
  if (!saneName(cells[name])) return null;
  const length = cells.length > 2 && table.header?.length >= 0 ? cells[table.header.length] : null;
  return { roleText: cells[role], name: cells[name], slotLength: length && LENGTH.test(length) ? parseSlotLength(length) : null };
}

/** A slot's length on a line of its own, "(4:00-6:00 min)", or null. */
function lengthLine(shape) {
  if (shape.cells.length !== 1) return null;
  const inner = shape.text.replace(/^\((.*)\)$/, '$1').trim();
  return LENGTH.test(inner) ? parseSlotLength(inner) : null;
}

/**
 * Whether a line can be the name under a role line: short, not a line that
 * describes a speech or gives a length, and not itself a role or a row.
 */
function canBeName(shape, table) {
  const line = shape.text;
  return (
    !shape.noise &&
    !lengthLine(shape) &&
    !shape.whole &&
    line.length < 100 &&
    !ORDINAL.test(line) &&
    !DATE_LINE.test(line) &&
    !USER_DATE_LINE.test(line) &&
    !hasProjectRef(line) &&
    !TIME_RANGE.test(line) &&
    !describesSpeech(line) &&
    !cellRow(shape, table)
  );
}

const describesRow = (line) => hasProjectRef(line) || TIME_RANGE.test(line) || DATE_LINE.test(line) || USER_DATE_LINE.test(line) || /previous evaluators/i.test(line);

/**
 * Whether a text is a table of roles and names the reader can read, and how
 * it is laid out: `{header, side}`, or null. It is one when
 *  - a line heads it ("Role  Name", "Actual Meeting Roles"), or
 *  - it has a "1st Speaker" or a "2nd Evaluator": one is enough, however many
 *    lines of speech details surround it, or
 *  - it has role rows or role lines, and they, the names under them and the
 *    lines that describe a speech make up two thirds of it. Two stray role
 *    words in a list of names do not: read as a table, the other names would
 *    be dropped without a word.
 * It is none when a row has more cells than the reader can place: read for
 * its other rows, the text would come back with some of its people missing.
 */
function tableOf(shapes) {
  // A line that names the columns says more than one that only heads the table.
  const header = (shapes.find((shape) => shape.header?.columns > 0) ?? shapes.find((shape) => shape.header))?.header ?? null;
  let first = 0;
  let last = 0;
  let signature = false;
  for (const shape of shapes) {
    if (shape.noise) continue;
    if (shape.whole === 'signature') signature = true;
    if (shape.cells.length > 2 && (shape.first || shape.last) && header?.columns !== shape.cells.length) return null;
    if (shape.cells.length !== 2) continue;
    if (shape.first && !shape.last) first += 1;
    if (shape.last && !shape.first) last += 1;
    if (shape.first === 'signature' && !shape.last) signature = true;
  }
  let side = null;
  if (header && header.columns > 0) side = header.role < header.name ? 'first' : 'last';
  else if (first !== last) side = first > last ? 'first' : 'last';
  else if (header) side = 'first';
  const table = { header: header && header.columns > 0 ? header : null, side };
  if (header || signature) return table;

  let units = 0;
  let explained = 0;
  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i];
    if (cellRow(shape, table)) {
      explained += 1;
      if (shape.first || shape.last) units += 1;
    } else if (shape.whole) {
      units += 1;
      explained += 1;
      const next = shapes[i + 1];
      if (next && canBeName(next, table)) {
        explained += 1;
        i += 1;
      }
    } else if (shape.noise || describesRow(shape.text)) {
      explained += 1;
    }
  }
  return units >= 1 && explained * 3 >= shapes.length * 2 ? table : null;
}

/**
 * The rows of a table of roles and names. A row is a line of cells (cellRow),
 * or a role alone on its line with the name on a line under it. Every other
 * line describes the row above it (a speech's title, its project, the people
 * who evaluated the speaker before) and is passed over.
 *
 * `unused` counts the lines it took nothing from and does not know for a
 * speech's details, a time or a header: a second name under a role line, a
 * line of notes. The user is told, and can add each line as a speaker.
 */
function readTable(shapes, book, table) {
  const items = [];
  let leftOut = 0;
  let unused = 0;
  // The role of a role line that has no name yet, and the length given for its slot.
  let pending = null;
  let pendingLength = null;
  const add = (roleText, name, slotLength = null) => {
    if (book.untimed(roleText)) leftOut += 1;
    else items.push(book.item(name, roleText, slotLength));
  };

  for (let i = 0; i < shapes.length; i += 1) {
    const shape = shapes[i];
    if (shape.noise) continue;

    // A line that is only a length ("(4:00-6:00 min)" under a speaker) is how
    // long the slot above runs, or the one whose name is still to come.
    const length = lengthLine(shape);
    if (length) {
      const last = items[items.length - 1];
      if (pending !== null) pendingLength = length;
      else if (last && !last.role && !last.slotLength) last.slotLength = length;
      continue;
    }

    const row = cellRow(shape, table);
    if (row) {
      add(row.roleText, row.name, row.slotLength);
      pending = null;
      continue;
    }

    if (shape.whole) {
      // The slot's length may stand between the role and its name.
      let at = i + 1;
      let lengthNext = null;
      while (at < shapes.length && !shapes[at].gapBefore && lengthLine(shapes[at])) {
        lengthNext = lengthLine(shapes[at]);
        at += 1;
      }
      const next = shapes[at];
      const nameNext = next && !next.gapBefore && canBeName(next, table) ? next : null;
      // One of the user's roles is a role line only with a name right under
      // it: alone, it can be the title of a speech ("Opening"). And then it is
      // not the name of the role above either, and that role has nobody in it:
      // a name further down is put on neither by a guess.
      if (shape.whole === 'named' && !nameNext) {
        pending = null;
        continue;
      }
      // Any role line ends the role above it, which had nobody in it.
      pending = shape.text;
      pendingLength = null;
      if (nameNext) {
        add(pending, nameNext.text, lengthNext);
        pending = null;
        i = at;
      }
      continue;
    }

    // A name for the role line above, when one is still waiting. Not a line
    // that describes a speech, nor a line of the list of earlier evaluators
    // (a user name and a date): canBeName knows both.
    if (pending !== null && canBeName(shape, table)) {
      add(pending, shape.text, pendingLength);
      pending = null;
    } else if (!describesRow(shape.text) && !describesSpeech(shape.text) && !hasClockTime(shape.text) && lineRow(shape, i, book)) {
      // Not a time, nor only a length or a project in brackets: a line nobody was read from.
      unused += 1;
    }
  }
  return { items, leftOut, unused };
}

// ---------------------------------------------------------------------------
// One speaker per line
// ---------------------------------------------------------------------------

/** A side of a line without the marks and spaces at its ends. */
function bare(text) {
  let start = 0;
  let end = text.length;
  while (start < end && isGap(text[start])) start += 1;
  while (end > start && isGap(text[end - 1])) end -= 1;
  return text.slice(start, end);
}

/** Where a line sets two parts apart: each run of marks and spaces that does. One pass. */
function separatorRuns(line) {
  const runs = [];
  let i = 0;
  while (i < line.length) {
    if (!isGap(line[i])) {
      i += 1;
      continue;
    }
    let j = i;
    let marked = false;
    while (j < line.length && isGap(line[j])) {
      if (SEPARATORS.has(line[j])) marked = true;
      j += 1;
    }
    if (!marked) {
      const run = line.slice(i, j);
      marked = run.includes('  ') || run.includes(' -') || run.includes('- ');
    }
    if (marked && i > 0 && j < line.length) runs.push({ start: i, end: j });
    i = j;
  }
  return runs;
}

/**
 * A line with no role in brackets, cut into role and name where a mark sets
 * them apart, or null. It is cut only when it is clear which part is the role:
 * one part is a role of the user's and the other is not, or, failing that, one
 * part is a role the reader knows and the other is none. A line it cannot be
 * sure of stays whole ("Smith, John", "Carol - Keynote Address").
 */
function splitAtMark(line, book) {
  const runs = separatorRuns(line);
  if (runs.length === 0) return null;
  // The role is at the start or at the end, so a few marks from each end are enough to try.
  const tried = runs.length <= 8 ? runs : [...runs.slice(0, 4), ...runs.slice(-4)];
  const named = [];
  const known = [];
  for (const run of tried) {
    const left = bare(line.slice(0, run.start));
    const right = bare(line.slice(run.end));
    if (!left || !right) continue;
    const leftIs = book.evidence(left);
    const rightIs = book.evidence(right);
    if (leftIs === 'named' && rightIs === 'named') return null;
    if (leftIs === 'named') named.push({ roleText: left, name: right });
    else if (rightIs === 'named') named.push({ roleText: right, name: left });
    else if (leftIs && !rightIs) known.push({ roleText: left, name: right });
    else if (rightIs && !leftIs) known.push({ roleText: right, name: left });
  }
  const found = named.length > 0 ? named : known;
  if (found.length === 0) return null;
  // Two cuts that disagree: "Ice Breaker - Bob - Standard Speech".
  return found.every((cut) => roleKey(cut.roleText) === roleKey(found[0].roleText)) ? found[0] : null;
}

/**
 * A line with only a space between name and role ("John Doe Ice Breaker"):
 * the role of the user's it ends with, or begins with, and the rest. The last
 * words are tried first, the longest role first.
 */
function splitAtSpace(line, book) {
  const words = [...line.matchAll(/[\p{L}\p{N}]+/gu)];
  const most = Math.min(6, words.length - 1);
  for (let count = most; count >= 1; count -= 1) {
    const at = words[words.length - count].index;
    const roleText = bare(line.slice(at));
    if (book.evidence(roleText) === 'named') return { side: 'last', roleText, name: bare(line.slice(0, at)) };
  }
  for (let count = most; count >= 1; count -= 1) {
    const word = words[count - 1];
    const at = word.index + word[0].length;
    const roleText = bare(line.slice(0, at));
    if (book.evidence(roleText) === 'named') return { side: 'first', roleText, name: bare(line.slice(at)) };
  }
  return null;
}

/**
 * One line as one speaker: `{name, roleText, how}`, or null for a line that
 * is none.
 *  - 'bracket': the role is the last "(...)" group that is not a length or a
 *    project, the name is the line without its groups ("Speaker N" when that
 *    leaves nothing). The brackets win over a role elsewhere in the line (#90).
 *  - 'mark': a mark sets role and name apart (splitAtMark).
 *  - 'role': the line is one of the user's roles and nothing else: a slot, or
 *    a break, named by its role.
 *  - 'plain': a name with no role.
 */
function lineRow(shape, index, book) {
  const line = shape.text;
  const groups = bracketGroups(line);
  const roleGroups = groups.filter((group) => !isAside(group));
  const nameOr = (name) => name || `Speaker ${index + 1}`;
  // How long the slot runs, when a pair of brackets says only that: "(2-3 min)".
  const lengthGroup = groups.find((group) => LENGTH.test(group.text));
  let slotLength = lengthGroup ? parseSlotLength(lengthGroup.text) : null;
  if (roleGroups.length > 0) {
    let roleText = roleGroups[roleGroups.length - 1].text;
    // "(Grammarian, 2-3 min)": the role, and its length after it.
    const split = ROLE_THEN_LENGTH.exec(roleText);
    const splitLength = split ? parseSlotLength(split[2]) : null;
    if (splitLength) {
      roleText = bare(split[1]);
      slotLength = slotLength ?? splitLength;
    }
    return { name: nameOr(withoutGroups(line, groups)), roleText, how: 'bracket', slotLength };
  }
  const plain = groups.length > 0 ? withoutGroups(line, groups) : line;
  // Nothing but a length or a project in brackets: a line about the speaker above, not a speaker.
  if (!plain) return null;
  // A table row of three cells or more is not cut: which two would be role and name?
  const cut = shape.tab && shape.cells.length > 2 ? null : splitAtMark(plain, book);
  if (cut) return { ...cut, how: 'mark', slotLength };
  if (book.named(plain)) return { name: plain, roleText: plain, how: 'role', slotLength };
  return { name: nameOr(plain), roleText: '', how: 'plain' };
}

/**
 * Every line as one speaker. With `everyLine` each line is a row whatever the
 * text is; without it the text has to look like a list of speakers, or null
 * comes back:
 *  - at least half its lines give a role in brackets or behind a mark, and
 *    fewer than half carry a clock time (a schedule's "(5-7 min)" is not a
 *    role), or
 *  - every line is short and has no clock time: a plain list of names.
 */
function readLines(allShapes, book, { everyLine = false } = {}) {
  const read = allShapes.map((shape, index) => lineRow(shape, index, book) ?? (everyLine ? { name: shape.text, roleText: '', how: 'plain' } : null));
  const shapes = allShapes.filter((_, i) => read[i]);
  const rows = read.filter(Boolean);
  if (shapes.length === 0) return null;
  if (!everyLine) {
    // A row of a table with more columns than the reader can place is no speaker's line.
    if (shapes.some((shape) => shape.tab && shape.cells.length > 2)) return null;
    const clocked = shapes.filter((shape) => hasClockTime(shape.text)).length;
    const marked = rows.filter((row) => row.how === 'bracket' || row.how === 'mark').length;
    const sure = marked * 2 >= shapes.length && clocked * 2 < shapes.length;
    const listOfNames = () =>
      clocked === 0 && shapes.every((shape, i) => shape.text.length <= NAME_LINE_MAX && (!shape.tab || rows[i].how !== 'plain'));
    if (!sure && !listOfNames()) return null;
  }

  // Only a space between name and role: read when three lines or more, and
  // two thirds of the lines with no other role, have a role of the user's at
  // the same end. One name that happens to end in a role word is a name.
  const plain = rows.map((row, i) => (row.how === 'plain' && shapes[i].cells.length === 1 ? splitAtSpace(row.name, book) : null));
  const open = rows.filter((row) => row.how === 'plain').length;
  for (const side of ['last', 'first']) {
    const count = plain.filter((cut) => cut?.side === side && cut.name).length;
    if (count < 3 || count * 3 < open * 2) continue;
    plain.forEach((cut, i) => {
      if (cut?.side === side && cut.name) rows[i] = { name: cut.name, roleText: cut.roleText, how: 'mark' };
    });
    break;
  }

  const items = [];
  let leftOut = 0;
  for (const row of rows) {
    if (!everyLine && row.how !== 'plain' && book.untimed(row.roleText)) leftOut += 1;
    else items.push(book.item(row.name, row.roleText, row.slotLength));
  }
  // Every line is a row here, or only a length or a project in brackets.
  return { items, leftOut, unused: 0 };
}

// ---------------------------------------------------------------------------

/**
 * Reads the speakers out of a pasted agenda.
 *
 * `roleNames` are the roles the user can pick now. Each item is
 * `{name, role, roleText}`: `role` is the entry of `roleNames` the agenda
 * names for that row, or null; `roleText` is the role as the agenda words it
 * ('' when it gives none). `leftOut` counts the rows left out because the
 * timer does not time their role. `unused` counts the lines no row was read
 * from that the reader does not know for a header, a time or a speech's
 * details (readTable). `ok` is false, with no items, when the
 * reader cannot tell the rows of the text.
 *
 * `aliases` (`{wording: role}`) reads a role the agenda words one way as a
 * role the user made under another name (see roleBook).
 *
 * `strict` is for a text nobody is looking at: an uploaded file's, in the
 * Worker. A reading that left most rows without a role would come back as
 * "Found N speakers" with the roles still to pick, where the model can say
 * which role each one is. So only a reading that gave at least half its rows
 * a role counts, and one clock time is enough to doubt it. A paste is
 * different: its count shows under the box before anything is added.
 *
 * @param {string} text
 * @param {string[]} [roleNames]
 * @param {{strict?: boolean, aliases?: Object<string, string>}} [options]
 * @returns {{ok: boolean, items: Array<{name: string, role: string|null, roleText: string, slotLength?: {min: number, max: number}}>, leftOut: number, unused: number}}
 */
export function readAgendaText(text, roleNames = [], { strict = false, aliases = null } = {}) {
  const book = roleBook(roleNames, aliases);
  const shapes = shapesOf(text, book);
  if (!shapes || shapes.length === 0) return nothing();

  const table = tableOf(shapes);
  let read = table ? readTable(shapes, book, table) : null;
  // A table that reads nobody helps nobody: the text may still be a list.
  if (!read || (read.items.length === 0 && read.leftOut === 0)) read = readLines(shapes, book);
  if (!read) return nothing();

  if (strict) {
    const withRole = read.items.filter((item) => item.role).length;
    if (withRole === 0 || withRole * 2 < read.items.length || shapes.some((shape) => hasClockTime(shape.text))) return nothing();
  }
  return { ok: true, items: read.items, leftOut: read.leftOut, unused: read.unused };
}

/**
 * Every line of a text as one speaker, for a text the reader claimed nothing
 * of and the user wants added as it is. No line is left out. A line still
 * gets the role it names, in brackets or behind a mark.
 *
 * @param {string} text
 * @param {string[]} [roleNames]
 * @param {{aliases?: Object<string, string>}} [options] - as for readAgendaText
 * @returns {Array<{name: string, role: string|null, roleText: string, slotLength?: {min: number, max: number}}>}
 */
export function readAgendaLines(text, roleNames = [], { aliases = null } = {}) {
  const book = roleBook(roleNames, aliases);
  const shapes = [];
  for (const raw of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    // Past the longest line the reader takes, the line is a name as it stands.
    if (line) shapes.push(line.length > AGENDA_LINE_MAX ? { text: line, cells: [line], tab: false, long: true } : { text: line, ...cellsOf(line) });
  }
  const long = shapes.some((shape) => shape.long);
  if (long) return shapes.map((shape) => book.item(shape.text, ''));
  return readLines(shapes, book, { everyLine: true })?.items ?? [];
}
