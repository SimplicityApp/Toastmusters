import { readAgendaText, readAgendaLines, isCountedSlot } from '../agendaReader.js';
import { checkRolesToCreate, formatSlotLength, rolesToCreate } from '../agendaRoles.js';
import { cleanSlotLength } from '../agendaImport.js';
import { parseSlotLength } from '../roleListText.js';
import { BREAK_ROLE, DEFAULT_CUSTOM_RULES, ROLE_OPTIONS, getDefaultGraceAfterRed } from '../timingRules.js';

// Create these roles (#241, AC-21 to AC-26): the slot lengths the readers keep,
// the roles offered, and the checks before any is created.

const BUILT_INS = ROLE_OPTIONS;

describe('parseSlotLength', () => {
  it('reads a range that ends in its unit, in brackets or not', () => {
    expect(parseSlotLength('2-3 min')).toEqual({ min: 120, max: 180 });
    expect(parseSlotLength('(4:00-6:00 min)')).toEqual({ min: 240, max: 360 });
    expect(parseSlotLength('1 to 2 minutes')).toEqual({ min: 60, max: 120 });
    expect(parseSlotLength('1–2 min.')).toEqual({ min: 60, max: 120 });
    expect(parseSlotLength('90s-2min')).toEqual({ min: 90, max: 120 });
    expect(parseSlotLength('30-60 sec')).toEqual({ min: 30, max: 60 });
  });

  it('takes no clock times, no single length and no range that falls', () => {
    expect(parseSlotLength('7:05-7:10')).toBeNull();
    expect(parseSlotLength('3 min')).toBeNull();
    expect(parseSlotLength('3-2 min')).toBeNull();
    expect(parseSlotLength('5 / 6 / 7 min')).toBeNull();
    expect(parseSlotLength('1-2 min + 0:30')).toBeNull();
    expect(parseSlotLength('20-30 hours')).toBeNull();
    expect(parseSlotLength('Grammarian')).toBeNull();
    expect(parseSlotLength('')).toBeNull();
    expect(parseSlotLength(null)).toBeNull();
  });
});

describe('cleanSlotLength and formatSlotLength', () => {
  it('keeps only whole seconds from 1 s to 24 h that rise', () => {
    expect(cleanSlotLength({ min: 60, max: 120 })).toEqual({ min: 60, max: 120 });
    expect(cleanSlotLength({ min: 120, max: 60 })).toBeNull();
    expect(cleanSlotLength({ min: 0, max: 60 })).toBeNull();
    expect(cleanSlotLength({ min: 1.5, max: 60 })).toBeNull();
    expect(cleanSlotLength({ min: 60, max: 86_401 })).toBeNull();
    expect(cleanSlotLength('1-2 min')).toBeNull();
    expect(cleanSlotLength(null)).toBeNull();
  });

  it('writes whole minutes as minutes, anything else as m:ss', () => {
    expect(formatSlotLength({ min: 120, max: 180 })).toBe('2–3 min');
    expect(formatSlotLength({ min: 90, max: 120 })).toBe('1:30–2:00');
  });
});

describe('the agenda reader keeps the length of a slot with no role', () => {
  const slot = (text, roles = BUILT_INS) => readAgendaText(text, roles).items.map((item) => [item.name, item.role, item.roleText, item.slotLength ?? null]);

  it('from the role\'s own brackets, the length taken off the role', () => {
    expect(slot('Priya Sharma (Grammarian, 2-3 min)\nJordan Blake (Ah Counter 1-2 min)\nLi Wei (Word of the Day)')).toEqual([
      ['Priya Sharma', null, 'Grammarian', { min: 120, max: 180 }],
      ['Jordan Blake', null, 'Ah Counter', { min: 60, max: 120 }],
      ['Li Wei', null, 'Word of the Day', null],
    ]);
  });

  it('from brackets of its own, beside the role or behind a mark', () => {
    expect(slot('Priya Sharma (Grammarian) (2-3 min)\nJordan Blake - Ah Counter (1-2 min)\nAna Costa (Ah Counter)')).toEqual([
      ['Priya Sharma', null, 'Grammarian', { min: 120, max: 180 }],
      ['Jordan Blake', null, 'Ah Counter', { min: 60, max: 120 }],
      ['Ana Costa', null, 'Ah Counter', null],
    ]);
  });

  it('so a role written with its length now matches the role of that name', () => {
    expect(slot('Sarah Chen (Ice Breaker, 4-6 min)\nBob (Standard Speech 5-7 min)')).toEqual([
      ['Sarah Chen', 'Ice Breaker', 'Ice Breaker', null],
      ['Bob', 'Standard Speech', 'Standard Speech', null],
    ]);
  });

  it('from a time column under a head that names it, never a clock time', () => {
    const table = ['Role\tName\tTime', 'Grammarian\tPriya Sharma\t2-3 min', 'Ah Counter\tJordan Blake\t7:05', 'Ice Breaker\tSarah Chen\t4-6 min'].join('\n');
    expect(slot(table)).toEqual([
      ['Priya Sharma', null, 'Grammarian', { min: 120, max: 180 }],
      ['Jordan Blake', null, 'Ah Counter', null],
      ['Sarah Chen', 'Ice Breaker', 'Ice Breaker', null],
    ]);
  });

  it('from a line of its own under the row, or between a role line and its name', () => {
    const table = ['1st Speaker\tSarah Chen', 'My Journey', '(4:00-6:00 min)', 'Grammarian', '(1-2 min)', 'Priya Sharma'].join('\n');
    expect(slot(table)).toEqual([
      ['Sarah Chen', null, '1st Speaker', { min: 240, max: 360 }],
      ['Priya Sharma', null, 'Grammarian', { min: 60, max: 120 }],
    ]);
  });

  it('every line as a speaker keeps it too', () => {
    expect(readAgendaLines('Priya Sharma (Grammarian, 2-3 min)', BUILT_INS)).toEqual([
      { name: 'Priya Sharma', role: null, roleText: 'Grammarian', slotLength: { min: 120, max: 180 } },
    ]);
  });
});

describe('the agenda reader reads a renamed role through an alias', () => {
  const roles = [...BUILT_INS, 'Ah Counter Report'];

  it('maps the agenda\'s wording to the role made for it', () => {
    const read = readAgendaText('Jordan Blake (Ah Counter)\nAna Costa (ah-counter)', roles, { aliases: { 'Ah Counter': 'Ah Counter Report' } });
    expect(read.items.map((item) => item.role)).toEqual(['Ah Counter Report', 'Ah Counter Report']);
    expect(readAgendaLines('Jordan Blake (Ah Counter)', roles, { aliases: { 'Ah Counter': 'Ah Counter Report' } })[0].role).toBe('Ah Counter Report');
  });

  it('ignores an alias to a role the user does not have, and never overrides a role\'s own name', () => {
    expect(readAgendaText('Jordan Blake (Ah Counter)', BUILT_INS, { aliases: { 'Ah Counter': 'Nope' } }).items[0].role).toBeNull();
    expect(readAgendaText('Bob (Ice Breaker)', roles, { aliases: { 'Ice Breaker': 'Ah Counter Report' } }).items[0].role).toBe('Ice Breaker');
  });
});

describe('creating the roles an agenda names never loses anyone it named', () => {
  const people = (text, roles) => readAgendaText(text, roles).items.map((item) => item.name);
  /** The agenda read again with the roles it asked for, as after Create. */
  const afterCreate = (text) => {
    const rows = readAgendaText(text, ['Evaluator']).items.map((item) => (item.role ? {} : item));
    const created = rolesToCreate(rows, ['Evaluator']).map((role) => role.name);
    return { created, items: readAgendaText(text, ['Evaluator', ...created]).items };
  };

  it.each([
    ['a length between the role and its name', '1st Speaker\n5-7 min\nAlice\nGrammarian\n2-3 min\nBob', ['Alice', 'Bob'], ['Grammarian']],
    ['a blank line between the role and its name', '1st Speaker\nAlice\n\nGrammarian\n\nBob Li\n\nAh Counter\n\nCara Ng', ['Alice', 'Bob Li', 'Cara Ng'], ['Grammarian', 'Ah Counter']],
    ['the name right under the role', '1st Speaker\nAlice\nGrammarian\nBob\nAh Counter\nCara', ['Alice', 'Bob', 'Cara'], ['Grammarian', 'Ah Counter']],
    ['roles and names in columns', '1st Speaker\tAlice\nGrammarian\tBob\nAh Counter\tCara', ['Alice', 'Bob', 'Cara'], ['Grammarian', 'Ah Counter']],
    ['roles in brackets', 'Alice (Evaluator)\nBob (Grammarian, 2-3 min)\nCara (Word of the Day)', ['Alice', 'Bob', 'Cara'], ['Grammarian', 'Word of the Day']],
  ])('with %s', (_layout, text, names, roles) => {
    expect(people(text, ['Evaluator'])).toEqual(names);
    const { created, items } = afterCreate(text);
    expect(created).toEqual(roles);
    expect(items.map((item) => item.name)).toEqual(names);
    expect(items.filter((item) => roles.includes(item.role)).length).toBe(roles.length);
  });

  it("still takes no name for a user's own role that stands alone, like the title of a speech", () => {
    const text = '1st Speaker\nAlice\nOpening\n\nBob Li';
    expect(readAgendaText(text, ['Opening']).items).toEqual([expect.objectContaining({ name: 'Alice' })]);
  });
});

describe('isCountedSlot', () => {
  it('knows a slot by its count', () => {
    for (const text of ['1st Speaker', '2nd Evaluator', 'Speaker 1', 'Evaluator #2', '3rd Table Topics Speaker']) expect(isCountedSlot(text)).toBe(true);
    for (const text of ['Grammarian', 'Ah Counter', 'Word of the Day', '1min Role', '']) expect(isCountedSlot(text)).toBe(false);
  });
});

describe('rolesToCreate', () => {
  const rows = [
    { roleText: 'Grammarian', slotLength: { min: 120, max: 180 } },
    { roleText: 'Ah Counter' },
    { roleText: 'Word of the Day' },
    { roleText: 'ah-counter', slotLength: { min: 60, max: 120 } },
    { roleText: '' },
    { roleText: '1st Speaker', slotLength: { min: 240, max: 360 } },
    { roleText: 'Standard Speech' },
    { roleText: BREAK_ROLE },
  ];

  it('offers each role name once, in agenda order, unticked, with the rows that use it', () => {
    expect(rolesToCreate(rows, BUILT_INS)).toEqual([
      { key: 'grammarian', written: 'Grammarian', name: 'Grammarian', uses: 1, rows: [0], green: '2:00', yellow: '2:30', red: '3:00', from: '2–3 min', ticked: false },
      { key: 'ahcounter', written: 'Ah Counter', name: 'Ah Counter', uses: 2, rows: [1, 3], green: '1:00', yellow: '1:30', red: '2:00', from: '1–2 min', ticked: false },
      { key: 'wordoftheday', written: 'Word of the Day', name: 'Word of the Day', uses: 1, rows: [2], green: '0:30', yellow: '0:45', red: '1:00', from: null, ticked: false },
    ]);
  });

  it('times a role the agenda gives no length by the Custom defaults', () => {
    const [entry] = rolesToCreate([{ roleText: 'Toast' }], BUILT_INS);
    expect([entry.green, entry.yellow, entry.red]).toEqual(['0:30', '0:45', '1:00']);
    expect(DEFAULT_CUSTOM_RULES).toMatchObject({ green: 30, yellow: 45, red: 60 });
    expect(entry.from).toBeNull();
  });

  it('offers nothing for roles the user has, counted slots, the break, or no role text', () => {
    expect(rolesToCreate([{ roleText: 'ice-breaker' }, { roleText: 'Speaker 2' }, { roleText: BREAK_ROLE }, { roleText: '  ' }, {}], BUILT_INS)).toEqual([]);
    expect(rolesToCreate(null, BUILT_INS)).toEqual([]);
  });

  it('offers at most 60', () => {
    const many = Array.from({ length: 70 }, (_, i) => ({ roleText: `Role ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}` }));
    expect(rolesToCreate(many, BUILT_INS)).toHaveLength(60);
  });
});

describe('checkRolesToCreate', () => {
  const offered = () => rolesToCreate([{ roleText: 'Grammarian', slotLength: { min: 120, max: 180 } }, { roleText: 'Ah Counter' }, { roleText: 'Word of the Day' }], BUILT_INS);

  it('is not ready until a role is ticked', () => {
    expect(checkRolesToCreate(offered(), BUILT_INS)).toEqual({ errors: [null, null, null], roles: [], ticked: 0, ready: false });
  });

  it('gives the ticked roles that pass, with the default grace for their name', () => {
    const rows = offered();
    rows[0].ticked = true;
    rows[2].ticked = true;
    rows[2].name = 'Word of the Day Report';
    const check = checkRolesToCreate(rows, BUILT_INS);
    expect(check.ready).toBe(true);
    expect(check.ticked).toBe(2);
    expect(check.roles).toEqual([
      { written: 'Grammarian', name: 'Grammarian', rows: [0], rules: { green: 120, yellow: 150, red: 180, graceAfterRed: getDefaultGraceAfterRed('Grammarian') } },
      { written: 'Word of the Day', name: 'Word of the Day Report', rows: [2], rules: { green: 30, yellow: 45, red: 60, graceAfterRed: getDefaultGraceAfterRed('Word of the Day Report') } },
    ]);
  });

  it('runs Save\'s checks on each ticked role, and only on those', () => {
    const rows = offered().map((row) => ({ ...row, ticked: true }));
    const at = (patch) => {
      const copy = rows.map((row) => ({ ...row }));
      Object.assign(copy[1], patch);
      return checkRolesToCreate(copy, BUILT_INS);
    };
    expect(at({ name: ' ' }).errors[1]).toEqual({ field: 'name', message: 'Give the role a name.' });
    expect(at({ name: 'x'.repeat(61) }).errors[1].message).toBe('A role name can be at most 60 characters.');
    expect(at({ name: BREAK_ROLE }).errors[1].field).toBe('name');
    expect(at({ name: 'speech evaluation' }).errors[1]).toEqual({ field: 'name', message: 'You already have a role with this name.' });
    expect(at({ name: 'GRAMMARIAN' }).errors[1]).toEqual({ field: 'name', message: 'Another ticked role has this name.' });
    expect(at({ green: 'soon' }).errors[1]).toEqual({ field: 'times', message: 'Write each time as m:ss, like 1:30.' });
    expect(at({ green: '0:00' }).errors[1]).toEqual({ field: 'times', message: 'Green must be more than 0:00.' });
    expect(at({ green: '0:45', yellow: '0:30' }).errors[1]).toEqual({ field: 'times', message: 'Yellow must be after green.' });
    expect(at({ red: '0:40' }).errors[1]).toEqual({ field: 'times', message: 'Red must be after yellow.' });
    expect(at({ red: '25:00:00' }).errors[1].field).toBe('times');
    expect(at({ green: '90s', yellow: '2 min', red: '2:30' }).errors[1]).toBeNull();
    const bad = at({ name: '' });
    expect(bad.ready).toBe(false);
    expect(bad.roles.map((role) => role.name)).toEqual(['Grammarian', 'Word of the Day']);
    // An unticked role is not checked at all.
    expect(checkRolesToCreate([{ ...rows[1], ticked: false, name: '' }], BUILT_INS).errors).toEqual([null]);
  });
});
