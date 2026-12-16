import {
  formatRoleTime,
  parseRoleTime,
  rangeToRules,
  parseRoleTimes,
  parseRoleLine,
  readRoleList,
  mostlyRoleList,
  formatRoleList,
  diffRoleList,
  applyRoleListDiff,
  defaultGraceFor,
  ROLE_TIME_MAX_SECONDS,
  ROLE_LIST_EXAMPLE,
} from '../roleListText.js';
import { BREAK_ROLE, DEFAULT_CUSTOM_RULES, DEFAULT_ROLE_RULES, ROLE_OPTIONS, getDefaultGraceAfterRed } from '../timingRules.js';

const FORMAT_MESSAGE = 'Not in the format. Write it like: Ah Counter: 1:00 / 1:30 / 2:00';

describe('formatRoleTime', () => {
  it.each([
    [0, '0:00'],
    [30, '0:30'],
    [90, '1:30'],
    [420, '7:00'],
    [600, '10:00'],
    [3599, '59:59'],
    [3600, '1:00:00'],
    [3725, '1:02:05'],
    [ROLE_TIME_MAX_SECONDS, '24:00:00'],
    [29.6, '0:30'],
  ])('writes %s seconds as "%s"', (seconds, text) => {
    expect(formatRoleTime(seconds)).toBe(text);
  });

  it('writes anything that is not a time as 0:00', () => {
    for (const value of [-5, NaN, Infinity, undefined, null, '30']) expect(formatRoleTime(value)).toBe('0:00');
  });
});

describe('parseRoleTime', () => {
  it.each([
    ['0:30', 30],
    ['1:00', 60],
    ['12:05', 725],
    ['00:45', 45],
    ['1:00:00', 3600],
    ['1:02:05', 3725],
    ['5:00 min', 300],
    ['90s', 90],
    ['90 s', 90],
    ['90 sec', 90],
    ['90 secs', 90],
    ['90 seconds', 90],
    ['1 second', 1],
    ['1m', 60],
    ['1 min', 60],
    ['3 mins', 180],
    ['1.5 min', 90],
    ['1.25 minutes', 75],
    ['2 minutes', 120],
    ['1 m 30 s', 90],
    ['1min30s', 90],
    ['1 min 30 sec', 90],
    ['1h', 3600],
    ['1 hour', 3600],
    ['2 hrs', 7200],
    ['1.5 hours', 5400],
    ['1h30m15s', 5415],
    ['90 SECONDS', 90],
    ['2 Min', 120],
    ['  0:30  ', 30],
    ['0:00', 0],
    ['10.4s', 10],
  ])('reads "%s" as %i seconds', (text, seconds) => {
    expect(parseRoleTime(text)).toBe(seconds);
  });

  it.each([
    ['a bare number, which says no unit', '5'],
    ['a bare decimal', '1.5'],
    ['nothing', ''],
    ['spaces', '   '],
    ['a negative clock time', '-1:00'],
    ['a negative number', '-5 min'],
    ['seconds past 59', '1:60'],
    ['one digit of seconds', '1:5'],
    ['seconds past 59 in h:mm:ss', '1:00:60'],
    ['a word', 'abc'],
    ['words after the time', '5 minutes ago'],
    ['a seconds word after m:ss', '1:00 s'],
    ['a number with no unit after one with', '1 min 30'],
    ['units out of order', '5 m 1 h'],
    ['a unit it does not take', '1 ms'],
    ['a comma for the decimal point', '1,5 min'],
    ['a unit alone', 'min'],
  ])('refuses %s ("%s")', (_why, text) => {
    expect(parseRoleTime(text)).toBeNull();
  });

  it('refuses what is not text at all', () => {
    expect(parseRoleTime(null)).toBeNull();
    expect(parseRoleTime(undefined)).toBeNull();
  });

  it('reads a bare number in the unit it is given, and only then', () => {
    expect(parseRoleTime('5', 'm')).toBe(300);
    expect(parseRoleTime('90', 's')).toBe(90);
    expect(parseRoleTime('1.5', 'h')).toBe(5400);
    expect(parseRoleTime('5', 'x')).toBeNull();
    expect(parseRoleTime('', 'm')).toBeNull();
    // A time that says its own unit keeps it.
    expect(parseRoleTime('90s', 'm')).toBe(90);
    expect(parseRoleTime('1:00', 's')).toBe(60);
  });
});

describe('rangeToRules: the one range rule (AC-9)', () => {
  it('puts green at the low end, red at the high end and yellow halfway', () => {
    expect(rangeToRules(60, 120)).toEqual({ green: 60, yellow: 90, red: 120 });
    expect(rangeToRules(300, 420)).toEqual({ green: 300, yellow: 360, red: 420 });
    expect(rangeToRules(30, 60)).toEqual({ green: 30, yellow: 45, red: 60 });
  });

  it('rounds to whole seconds', () => {
    expect(rangeToRules(61, 120)).toEqual({ green: 61, yellow: 91, red: 120 });
    expect(rangeToRules(60.4, 119.6)).toEqual({ green: 60, yellow: 90, red: 120 });
  });

  it('does not check the ends: the callers do', () => {
    expect(rangeToRules(120, 60)).toEqual({ green: 120, yellow: 90, red: 60 });
  });

  it.each([
    ['Short Roles', '0:30–1:00'],
    ['Table Topics Speech', '1–2 min'],
    ['Table Topics Evaluation', '0:30-1:00'],
    ['Standard Speech', '5–7 min'],
    ['Ice Breaker', '4–6 min'],
    ['Speech Evaluation', '2–3 min'],
    ['General Evaluation', '3–5 min'],
    ['Custom', '30s-1min'],
  ])('gives the built-in %s its times from its range %s', (role, range) => {
    const { green, yellow, red } = DEFAULT_ROLE_RULES[role];
    expect(rangeToRules(green, red)).toEqual({ green, yellow, red });
    expect(parseRoleTimes(range)).toEqual({ green, yellow, red, graceAfterRed: null });
  });
});

describe('parseRoleTimes', () => {
  const times = (green, yellow, red, graceAfterRed = null) => ({ green, yellow, red, graceAfterRed });

  it.each([
    ['0:30 / 0:45 / 1:00', times(30, 45, 60)],
    ['0:30/0:45/1:00', times(30, 45, 60)],
    ['0:30, 0:45, 1:00', times(30, 45, 60)],
    ['0:30 | 0:45 | 1:00', times(30, 45, 60)],
    ['0:30, 0:45 | 1:00', times(30, 45, 60)],
    ['5 / 6 / 7 min', times(300, 360, 420)],
    ['5/6/7min', times(300, 360, 420)],
    ['30 / 45 / 60 s', times(30, 45, 60)],
    ['1 / 1.5 / 2 minutes', times(60, 90, 120)],
    ['5:00 / 6:00 / 7:00 min', times(300, 360, 420)],
    ['90s / 2 min / 150 sec', times(90, 120, 150)],
  ])('reads three times "%s"', (text, expected) => {
    expect(parseRoleTimes(text)).toEqual(expected);
  });

  it.each([
    ['1–2 min', times(60, 90, 120)],
    ['1—2 min', times(60, 90, 120)],
    ['1-2m', times(60, 90, 120)],
    ['1 - 2 min', times(60, 90, 120)],
    ['1 to 2 minutes', times(60, 90, 120)],
    ['1 TO 2 MIN', times(60, 90, 120)],
    ['1:00-2:00', times(60, 90, 120)],
    ['1:00-2:00 min', times(60, 90, 120)],
    ['0:30 – 1:00', times(30, 45, 60)],
    ['90s-2min', times(90, 105, 120)],
    ['1 min - 2 min', times(60, 90, 120)],
    ['1-1.5 min', times(60, 75, 90)],
  ])('reads the range "%s" by the range rule', (text, expected) => {
    expect(parseRoleTimes(text)).toEqual(expected);
  });

  it.each([
    ['1:00 / 1:30 / 2:00 + 0:30', times(60, 90, 120, 30)],
    ['1:00 / 1:30 / 2:00 +0:30', times(60, 90, 120, 30)],
    ['1-2 min +30s', times(60, 90, 120, 30)],
    ['5 / 6 / 7 min + 15 sec', times(300, 360, 420, 15)],
    ['1–2 min + 0:00', times(60, 90, 120, 0)],
    ['1–2 min + 1 min', times(60, 90, 120, 60)],
  ])('reads a grace after red in "%s"', (text, expected) => {
    expect(parseRoleTimes(text)).toEqual(expected);
  });

  it.each([
    ['two times', '0:30 / 0:45'],
    ['one time', '0:30'],
    ['four times', '0:30 / 0:45 / 1:00 / 1:15'],
    ['bare numbers with no unit', '5 / 6 / 7'],
    ['a range with no unit', '1-2'],
    ['words after the times', '5 / 6 / 7 min each'],
    ['words before the times', 'about 1-2 min'],
    ['a range with three ends', '1-2-3 min'],
    ['a unit that is not at the end', '5 min / 6 / 7'],
    ['a list and a range at once', '1-2 / 3 / 4 min'],
    ['a bare grace', '1:00 / 1:30 / 2:00 + 30'],
    ['two graces', '1:00 / 1:30 / 2:00 + 0:30 + 0:15'],
    ['a plus with nothing after it', '1:00 / 1:30 / 2:00 +'],
    ['a range with an open end', '1- min'],
    ['nothing', ''],
    ['only a grace', '+ 0:30'],
  ])('refuses %s ("%s")', (_why, text) => {
    expect(parseRoleTimes(text)).toBeNull();
  });

  it('refuses a times part far longer than any real one', () => {
    expect(parseRoleTimes(`${' '.repeat(10)}1 / 2 / ${'3'.repeat(300)} min`)).toBeNull();
  });
});

describe('parseRoleLine', () => {
  it('takes the name before the colon and the times after it', () => {
    expect(parseRoleLine('Ah Counter: 1:00 / 1:30 / 2:00')).toEqual({
      name: 'Ah Counter',
      times: { green: 60, yellow: 90, red: 120, graceAfterRed: null },
    });
  });

  it('lets a name hold a colon: the first colon with times after it ends the name', () => {
    expect(parseRoleLine('Speech: Level 1: 5:00 / 6:00 / 7:00')).toEqual({
      name: 'Speech: Level 1',
      times: { green: 300, yellow: 360, red: 420, graceAfterRed: null },
    });
    expect(parseRoleLine('Speech:: 0:30 / 0:45 / 1:00')?.name).toBe('Speech:');
  });

  it('collapses the spaces in a name', () => {
    expect(parseRoleLine('   Ah   Counter :1-2 min  ')?.name).toBe('Ah Counter');
    expect(parseRoleLine('Ah\tCounter: 1-2 min')?.name).toBe('Ah Counter');
  });

  it('does not take a colon inside a time for the end of a name', () => {
    expect(parseRoleLine('Ah Counter 1:00 / 1:30 / 2:00')).toBeNull();
    expect(parseRoleLine('Speech 5:00-7:00 min')).toBeNull();
  });

  it('refuses a line with no name, no colon or no times', () => {
    expect(parseRoleLine(': 1:00 / 1:30 / 2:00')).toBeNull();
    expect(parseRoleLine('Ah Counter - 1:00 / 1:30 / 2:00')).toBeNull();
    expect(parseRoleLine('Ah Counter: one to two minutes')).toBeNull();
    expect(parseRoleLine('Ah Counter:')).toBeNull();
    expect(parseRoleLine('')).toBeNull();
    expect(parseRoleLine(null)).toBeNull();
  });

  it('reads a long line full of colons quickly', () => {
    const line = `${'x:'.repeat(10_000)} 1:00 / 1:30 / 2:00`;
    const started = Date.now();
    const read = parseRoleLine(line);
    expect(Date.now() - started).toBeLessThan(1000);
    // The last colon, the one before the times, ends the name.
    expect(read.name).toBe(`${'x:'.repeat(9_999)}x`);
    expect(read.times).toMatchObject({ green: 60, yellow: 90, red: 120 });
    expect(parseRoleLine(':'.repeat(20_000))).toBeNull();
  });
});

describe('readRoleList', () => {
  it('reads the issue\'s example, telling each row which role it edits', () => {
    const text = [
      'Short Roles: 0:30 / 0:45 / 1:00',
      'Table Topics Speech: 1:00 / 1:30 / 2:00',
      'Standard Speech: 5:00 / 6:00 / 7:00',
      'Ah Counter: 1:00 / 1:30 / 2:00',
    ].join('\n');
    const read = readRoleList(text, ROLE_OPTIONS);

    expect(read).toMatchObject({ recognised: true, contentLines: 4, formatLines: 4, errors: [] });
    expect(read.rows).toEqual([
      { line: 1, name: 'Short Roles', existing: 'Short Roles', green: 30, yellow: 45, red: 60, graceAfterRed: null },
      { line: 2, name: 'Table Topics Speech', existing: 'Table Topics Speech', green: 60, yellow: 90, red: 120, graceAfterRed: null },
      { line: 3, name: 'Standard Speech', existing: 'Standard Speech', green: 300, yellow: 360, red: 420, graceAfterRed: null },
      { line: 4, name: 'Ah Counter', existing: null, green: 60, yellow: 90, red: 120, graceAfterRed: null },
    ]);
  });

  it('matches a row to a role by roleKey and keeps the editor\'s spelling in `existing`', () => {
    const read = readRoleList('AH-COUNTER: 1-2 min\nstandard speech: 5-7 min', ['Ah Counter', 'Standard Speech']);
    expect(read.rows.map((row) => [row.name, row.existing])).toEqual([
      ['AH-COUNTER', 'Ah Counter'],
      ['standard speech', 'Standard Speech'],
    ]);
  });

  it('skips blank lines and comments, and counts line numbers as written', () => {
    const text = ['# Speeches', '', 'Standard Speech: 5-7 min', '##', '#', '   # indented comment', '#1 Speech: 5 / 6 / 7 min', '   '].join('\n');
    const read = readRoleList(text);

    expect(read).toMatchObject({ recognised: true, contentLines: 2, formatLines: 2, errors: [] });
    expect(read.rows.map((row) => [row.line, row.name])).toEqual([
      [3, 'Standard Speech'],
      [7, '#1 Speech'],
    ]);
  });

  it('reads a line for a role of the user\'s named with a leading "#", and keeps other such lines comments', () => {
    const order = ['# Speeches', 'Ah Counter'];
    const text = ['# Speeches: 5:00 / 6:00 / 7:00', '# Ah Counter: 1:00 / 1:30 / 2:00', 'Ah Counter: 1-2 min', '# Grammarian: 2-3 min', '# Speeches'].join('\n');
    const read = readRoleList(text, order);

    expect(read).toMatchObject({ recognised: true, contentLines: 2, formatLines: 2, errors: [] });
    // The commented-out "Ah Counter" and a role the user does not have stay comments.
    expect(read.rows.map((row) => [row.line, row.name, row.existing])).toEqual([
      [1, '# Speeches', '# Speeches'],
      [3, 'Ah Counter', 'Ah Counter'],
    ]);
    // Without such a role, the same line is a comment.
    expect(readRoleList(text, ['Ah Counter']).rows.map((row) => row.name)).toEqual(['Ah Counter']);
  });

  it('takes Windows and old Mac line endings', () => {
    const read = readRoleList('A: 1-2 min\r\nB: 2-3 min\rC: 3-4 min');
    expect(read.rows.map((row) => [row.line, row.name])).toEqual([
      [1, 'A'],
      [2, 'B'],
      [3, 'C'],
    ]);
  });

  it('points at a line not in the format, with the example', () => {
    const read = readRoleList('Ah Counter: 1-2 min\n  Grammarian 2 to 3 minutes  ');

    expect(read).toMatchObject({ recognised: false, contentLines: 2, formatLines: 1 });
    expect(read.errors).toEqual([{ line: 2, text: 'Grammarian 2 to 3 minutes', code: 'format', message: FORMAT_MESSAGE }]);
    expect(FORMAT_MESSAGE).toContain(ROLE_LIST_EXAMPLE);
  });

  it('refuses a new role\'s name over 60 characters', () => {
    const read = readRoleList(`${'x'.repeat(60)}: 1-2 min\n${'y'.repeat(61)}: 1-2 min`);
    expect(read.errors).toEqual([
      { line: 2, text: `${'y'.repeat(61)}: 1-2 min`, code: 'name', message: 'A role name can be at most 60 characters.' },
    ]);
  });

  it('lets a role the user already has keep a name over 60 characters', () => {
    const long = 'y'.repeat(61);
    const read = readRoleList(`${long}: 1-2 min\n${'z'.repeat(61)}: 1-2 min`, [long]);
    expect(read.rows.map((row) => row.existing)).toEqual([long, null]);
    expect(read.errors.map((error) => [error.line, error.code])).toEqual([[2, 'name']]);
  });

  it('refuses the break, however it is written', () => {
    const read = readRoleList(`${BREAK_ROLE}: 6:00 / 8:00 / 10:00\ntake-a-break: 1-2 min`);
    expect(read.errors.map((error) => [error.line, error.code, error.message])).toEqual([
      [1, 'break', 'Break is set by its length on the Live tab, not here.'],
      [2, 'break', 'Break is set by its length on the Live tab, not here.'],
    ]);
  });

  it.each([
    ['green at 0:00', 'A: 0:00 / 0:30 / 1:00', 'Green must be more than 0:00.'],
    ['yellow at green', 'A: 1:00 / 1:00 / 2:00', 'Yellow must be after green.'],
    ['yellow before green', 'A: 1:00 / 0:30 / 2:00', 'Yellow must be after green.'],
    ['a range that runs backwards', 'A: 2-1 min', 'Yellow must be after green.'],
    ['red at yellow', 'A: 1:00 / 1:30 / 1:30', 'Red must be after yellow.'],
    ['red before yellow', 'A: 1:00 / 2:00 / 1:30', 'Red must be after yellow.'],
    ['a time over 24 hours', 'A: 23:00:00 / 24:00:00 / 24:00:01', 'A time can be at most 24 hours.'],
    ['a grace over 24 hours', 'A: 1:00 / 1:30 / 2:00 + 25 hours', 'Grace can be at most 24 hours.'],
  ])('refuses %s', (_why, line, message) => {
    const read = readRoleList(line);
    expect(read.recognised).toBe(true);
    expect(read.errors).toEqual([{ line: 1, text: line, code: 'times', message }]);
    // The row is still there, for the dialog to point at.
    expect(read.rows).toHaveLength(1);
  });

  it('takes times up to 24 hours exactly, and a grace of none', () => {
    const read = readRoleList('A: 22:00:00 / 23:00:00 / 24:00:00 + 24:00:00\nB: 1-2 min + 0:00');
    expect(read.errors).toEqual([]);
    expect(read.rows[0]).toMatchObject({ red: ROLE_TIME_MAX_SECONDS, graceAfterRed: ROLE_TIME_MAX_SECONDS });
    expect(read.rows[1].graceAfterRed).toBe(0);
  });

  it('refuses a role named twice by roleKey, on the later line', () => {
    const read = readRoleList('Ah Counter: 1-2 min\nGrammarian: 2-3 min\nah-counter: 1:00 / 1:30 / 2:00', ['Ah Counter']);
    expect(read.errors).toEqual([
      { line: 3, text: 'ah-counter: 1:00 / 1:30 / 2:00', code: 'duplicate', message: 'ah-counter is already on line 1.' },
    ]);
    expect(read.rows.map((row) => row.existing)).toEqual(['Ah Counter', null, 'Ah Counter']);
  });

  it('tells names with no letters or digits apart by how they are written', () => {
    const read = readRoleList('?: 1-2 min\n!: 1-2 min\n?: 2-3 min');
    expect(read.errors.map((error) => [error.line, error.code])).toEqual([[3, 'duplicate']]);
  });

  it('refuses every role after the 60th', () => {
    const lines = Array.from({ length: 62 }, (_, i) => `Role ${i + 1}: 1-2 min`);
    const read = readRoleList(lines.join('\n'));
    expect(read.rows).toHaveLength(62);
    expect(read.errors).toEqual([
      { line: 61, text: 'Role 61: 1-2 min', code: 'too_many', message: 'At most 60 roles.' },
      { line: 62, text: 'Role 62: 1-2 min', code: 'too_many', message: 'At most 60 roles.' },
    ]);
  });

  it('lets a user with more than 60 roles list them all, and no more', () => {
    const order = Array.from({ length: 62 }, (_, i) => `Role ${i + 1}`);
    const lines = [...order, 'Role 63', 'Role 64'].map((name) => `${name}: 1-2 min`);
    const read = readRoleList(lines.join('\n'), order);
    expect(read.rows).toHaveLength(64);
    expect(read.errors).toEqual([
      { line: 63, text: 'Role 63: 1-2 min', code: 'too_many', message: 'At most 62 roles.' },
      { line: 64, text: 'Role 64: 1-2 min', code: 'too_many', message: 'At most 62 roles.' },
    ]);
    // A short list of the user's still has room for 60.
    expect(readRoleList(lines.slice(0, 61).join('\n'), ['Role 1']).errors.map((error) => [error.line, error.message])).toEqual([[61, 'At most 60 roles.']]);
  });

  it('gives a line one error, the first that applies', () => {
    const long = 'z'.repeat(61);
    const lines = [
      'A: 1-2 min',
      `${long}: 1-2 min`,
      `${long}: 0:00 / 0:00 / 0:00`, // name before times (and before duplicate)
      `${BREAK_ROLE}: 0:00 / 0:00 / 0:00`, // break before times
      'a: 2-1 min', // times before duplicate
      'Not a role line',
    ];
    const read = readRoleList(lines.join('\n'));
    expect(read.errors.map((error) => [error.line, error.code])).toEqual([
      [2, 'name'],
      [3, 'name'],
      [4, 'break'],
      [5, 'times'],
      [6, 'format'],
    ]);
  });

  it('says a text is recognised only when every content line is in the format', () => {
    expect(readRoleList('')).toMatchObject({ recognised: false, contentLines: 0, formatLines: 0, rows: [], errors: [] });
    expect(readRoleList('# only a comment\n\n')).toMatchObject({ recognised: false, contentLines: 0 });
    expect(readRoleList('A: 0:00 / 0:00 / 0:00').recognised).toBe(true);
    expect(readRoleList('A: 1-2 min\nnot a role').recognised).toBe(false);
    expect(readRoleList(null)).toMatchObject({ recognised: false, contentLines: 0 });
  });
});

describe('mostlyRoleList', () => {
  const mostly = (text) => mostlyRoleList(readRoleList(text));

  it('is true when at least half the content lines are in the format', () => {
    expect(mostly('A: 1-2 min\nB: 2-3 min\nC: 3-4 min\nnot a role')).toBe(true);
    expect(mostly('A: 1-2 min\nnot a role')).toBe(true);
    expect(mostly('A: 1-2 min')).toBe(true);
  });

  it('is false when fewer than half are, or none, or there is nothing', () => {
    expect(mostly('A: 1-2 min\nnot a role\nnor this')).toBe(false);
    expect(mostly('Our meeting has an Ah Counter for one to two minutes, and a Grammarian.')).toBe(false);
    expect(mostly('')).toBe(false);
    expect(mostlyRoleList(null)).toBe(false);
  });
});

describe('defaultGraceFor', () => {
  it('gives a built-in its own grace', () => {
    for (const name of ROLE_OPTIONS) expect(defaultGraceFor(name)).toBe(DEFAULT_ROLE_RULES[name].graceAfterRed);
    // Custom is the one whose own grace is not the default for its name.
    expect(defaultGraceFor('Custom')).toBe(15);
    expect(getDefaultGraceAfterRed('Custom')).toBe(30);
  });

  it('gives any other name the default for a role of that name', () => {
    expect(defaultGraceFor('Ah Counter')).toBe(30);
    expect(defaultGraceFor('custom')).toBe(getDefaultGraceAfterRed('custom'));
    expect(defaultGraceFor('toString')).toBe(30);
    expect(defaultGraceFor(undefined)).toBe(30);
  });
});

describe('formatRoleList and the round trip (AC-2, AC-3)', () => {
  it('writes the built-ins in the editor\'s order, with grace only where it is not the default', () => {
    expect(formatRoleList(DEFAULT_ROLE_RULES, ROLE_OPTIONS)).toBe(
      [
        'Short Roles: 0:30 / 0:45 / 1:00',
        'Table Topics Speech: 1:00 / 1:30 / 2:00',
        'Table Topics Evaluation: 0:30 / 0:45 / 1:00',
        'Standard Speech: 5:00 / 6:00 / 7:00',
        'Ice Breaker: 4:00 / 5:00 / 6:00',
        'Speech Evaluation: 2:00 / 2:30 / 3:00',
        'General Evaluation: 3:00 / 4:00 / 5:00',
        // Custom's grace is its own 15 s, so none is written (the issue's example).
        'Custom: 0:30 / 0:45 / 1:00',
        '',
      ].join('\n')
    );
  });

  it('reads the built-ins back to exactly their rules, and finds nothing to change', () => {
    const text = formatRoleList(DEFAULT_ROLE_RULES, ROLE_OPTIONS);
    const read = readRoleList(text, ROLE_OPTIONS);

    expect(read).toMatchObject({ recognised: true, errors: [] });
    expect(read.rows.map(({ name, existing, green, yellow, red, graceAfterRed }) => ({ name, existing, green, yellow, red, graceAfterRed }))).toEqual(
      ROLE_OPTIONS.map((name) => {
        const { green, yellow, red, graceAfterRed } = DEFAULT_ROLE_RULES[name];
        return { name, existing: name, green, yellow, red, graceAfterRed: null };
      })
    );
    expect(diffRoleList(DEFAULT_ROLE_RULES, ROLE_OPTIONS, read.rows)).toEqual({ added: [], changed: [], removed: [], unchanged: ROLE_OPTIONS.length });
  });

  it('writes a grace that differs from a built-in\'s own, and reads Custom with none as its own 15 s', () => {
    const rules = { ...DEFAULT_ROLE_RULES, Custom: { ...DEFAULT_ROLE_RULES.Custom, graceAfterRed: 30 } };
    const text = formatRoleList(rules, ROLE_OPTIONS);
    expect(text).toContain('Custom: 0:30 / 0:45 / 1:00 + 0:30\n');
    expect(diffRoleList(rules, ROLE_OPTIONS, readRoleList(text, ROLE_OPTIONS).rows).changed).toEqual([]);

    // Taking the grace off sets Custom back to its own, not to 30 s.
    const back = diffRoleList(rules, ROLE_OPTIONS, readRoleList(text.replace(' + 0:30', ''), ROLE_OPTIONS).rows);
    expect(back.changed).toEqual([
      { name: 'Custom', from: { green: 30, yellow: 45, red: 60, graceAfterRed: 30 }, to: { green: 30, yellow: 45, red: 60, graceAfterRed: 15 } },
    ]);
  });

  it('writes the grace of a role the user made that matches Custom\'s, since its default is 30 s', () => {
    const rules = { 'New role': { green: 30, yellow: 45, red: 60, graceAfterRed: 15 } };
    const text = formatRoleList(rules, ['New role']);
    expect(text).toBe('New role: 0:30 / 0:45 / 1:00 + 0:15\n');
    const read = readRoleList(text, ['New role']);
    expect(read.rows[0].graceAfterRed).toBe(15);
    expect(diffRoleList(rules, ['New role'], read.rows)).toEqual({ added: [], changed: [], removed: [], unchanged: 1 });
  });

  it('round-trips a role whose name is over 60 characters', () => {
    const long = `Pathways Level 5 Project: ${'x'.repeat(40)}`;
    const rules = { [long]: { green: 300, yellow: 360, red: 420, graceAfterRed: 30 }, 'Ah Counter': { green: 60, yellow: 90, red: 120, graceAfterRed: 30 } };
    const order = Object.keys(rules);
    expect(long.length).toBeGreaterThan(60);

    const read = readRoleList(formatRoleList(rules, order), order);
    expect(read.errors).toEqual([]);
    expect(diffRoleList(rules, order, read.rows)).toEqual({ added: [], changed: [], removed: [], unchanged: 2 });
  });

  it('round-trips more than 60 roles', () => {
    const order = Array.from({ length: 62 }, (_, i) => `Role ${i + 1}`);
    const rules = Object.fromEntries(order.map((name, i) => [name, { green: 60 + i, yellow: 120 + i, red: 180 + i, graceAfterRed: 30 }]));

    const read = readRoleList(formatRoleList(rules, order), order);
    expect(read).toMatchObject({ recognised: true, formatLines: 62, errors: [] });
    expect(diffRoleList(rules, order, read.rows)).toEqual({ added: [], changed: [], removed: [], unchanged: 62 });
  });

  it('round-trips a role named with a leading "#", past a commented-out line of another', () => {
    const rules = {
      '# Speeches': { green: 300, yellow: 360, red: 420, graceAfterRed: 30 },
      'Ah Counter': { green: 60, yellow: 90, red: 120, graceAfterRed: 30 },
    };
    const order = Object.keys(rules);
    const text = formatRoleList(rules, order);
    expect(text).toBe('# Speeches: 5:00 / 6:00 / 7:00\nAh Counter: 1:00 / 1:30 / 2:00\n');

    const read = readRoleList(text, order);
    expect(read.rows.map((row) => row.existing)).toEqual(order);
    expect(diffRoleList(rules, order, read.rows)).toEqual({ added: [], changed: [], removed: [], unchanged: 2 });

    // The user comments out Ah Counter: that line is skipped, so Ah Counter is removed.
    const commented = readRoleList(text.replace('Ah Counter:', '# Ah Counter:'), order);
    expect(commented).toMatchObject({ recognised: true, contentLines: 1, errors: [] });
    expect(diffRoleList(rules, order, commented.rows).removed.map((role) => role.name)).toEqual(['Ah Counter']);
  });

  it('round-trips roles the user made, with grace that is not the default, long times and no grace at all', () => {
    const rules = {
      'Ah Counter': { green: 60, yellow: 90, red: 120, graceAfterRed: 45 },
      'Standard Speech': { green: 300, yellow: 360, red: 420, graceAfterRed: 0 },
      Keynote: { green: 900, yellow: 1200, red: 1500, graceAfterRed: 30 },
      'Speech: Level 1': { green: 240, yellow: 300, red: 360, graceAfterRed: 60 },
      'All-day Workshop': { green: 3600, yellow: 5400, red: 7200, graceAfterRed: 600 },
      'No Grace Yet': { green: 61, yellow: 92, red: 123 },
      '#1 Speech': { green: 300, yellow: 360, red: 420, graceAfterRed: 30 },
    };
    const order = Object.keys(rules);
    const text = formatRoleList(rules, order);

    expect(text).toBe(
      [
        'Ah Counter: 1:00 / 1:30 / 2:00 + 0:45',
        'Standard Speech: 5:00 / 6:00 / 7:00 + 0:00',
        'Keynote: 15:00 / 20:00 / 25:00',
        'Speech: Level 1: 4:00 / 5:00 / 6:00 + 1:00',
        'All-day Workshop: 1:00:00 / 1:30:00 / 2:00:00 + 10:00',
        'No Grace Yet: 1:01 / 1:32 / 2:03',
        '#1 Speech: 5:00 / 6:00 / 7:00',
        '',
      ].join('\n')
    );
    const read = readRoleList(text, order);
    expect(read.errors).toEqual([]);
    expect(read.rows.map((row) => row.existing)).toEqual(order);
    expect(read.rows.map(({ name, green, yellow, red, graceAfterRed }) => [name, { green, yellow, red, graceAfterRed }])).toEqual([
      ['Ah Counter', { green: 60, yellow: 90, red: 120, graceAfterRed: 45 }],
      ['Standard Speech', { green: 300, yellow: 360, red: 420, graceAfterRed: 0 }],
      ['Keynote', { green: 900, yellow: 1200, red: 1500, graceAfterRed: null }],
      ['Speech: Level 1', { green: 240, yellow: 300, red: 360, graceAfterRed: 60 }],
      ['All-day Workshop', { green: 3600, yellow: 5400, red: 7200, graceAfterRed: 600 }],
      ['No Grace Yet', { green: 61, yellow: 92, red: 123, graceAfterRed: null }],
      ['#1 Speech', { green: 300, yellow: 360, red: 420, graceAfterRed: null }],
    ]);
    expect(diffRoleList(rules, order, read.rows)).toEqual({ added: [], changed: [], removed: [], unchanged: order.length });
  });

  it('leaves out the break, empty names and names with no rules (AC-2)', () => {
    const rules = {
      [BREAK_ROLE]: { green: 360, yellow: 480, red: 600, graceAfterRed: 0, countdown: true },
      'Ah Counter': { green: 60, yellow: 90, red: 120, graceAfterRed: 30 },
      '': { green: 1, yellow: 2, red: 3 },
    };
    expect(formatRoleList(rules, [BREAK_ROLE, '', '   ', 'No Rules', 'Ah Counter', null])).toBe('Ah Counter: 1:00 / 1:30 / 2:00\n');
    expect(formatRoleList(rules, ['toString', '__proto__'])).toBe('');
  });

  it('writes nothing for no roles', () => {
    expect(formatRoleList({}, [])).toBe('');
    expect(formatRoleList(null, null)).toBe('');
  });
});

describe('diffRoleList', () => {
  const RULES = {
    'Short Roles': { green: 30, yellow: 45, red: 60, graceAfterRed: 15 },
    'Table Topics Speech': { green: 60, yellow: 90, red: 120, graceAfterRed: 30 },
    'Standard Speech': { green: 300, yellow: 360, red: 420, graceAfterRed: 30 },
    Grammarian: { green: 60, yellow: 90, red: 120, graceAfterRed: 45 },
    [BREAK_ROLE]: { green: 360, yellow: 480, red: 600, graceAfterRed: 0, countdown: true },
  };
  const ORDER = ['Short Roles', 'Table Topics Speech', 'Standard Speech', 'Grammarian', BREAK_ROLE];
  const rowsOf = (text) => readRoleList(text, ORDER).rows;

  describe('a read in the format', () => {
    it('lists added, changed (old and new) and removed roles, and counts the rest (AC-4)', () => {
      const rows = rowsOf(['Ah Counter: 1–2 min', 'standard speech: 5:00 / 6:30 / 8:00', 'Short Roles: 0:30 / 0:45 / 1:00', 'Grammarian: 1:00 / 1:30 / 2:00'].join('\n'));

      expect(diffRoleList(RULES, ORDER, rows)).toEqual({
        added: [{ name: 'Ah Counter', rules: { green: 60, yellow: 90, red: 120, graceAfterRed: 30 }, checkTimes: false }],
        changed: [
          {
            name: 'Standard Speech',
            from: { green: 300, yellow: 360, red: 420, graceAfterRed: 30 },
            to: { green: 300, yellow: 390, red: 480, graceAfterRed: 30 },
          },
          // No grace written: the role's default, not the 45 it had.
          {
            name: 'Grammarian',
            from: { green: 60, yellow: 90, red: 120, graceAfterRed: 45 },
            to: { green: 60, yellow: 90, red: 120, graceAfterRed: 30 },
          },
        ],
        removed: [{ name: 'Table Topics Speech', rules: { green: 60, yellow: 90, red: 120, graceAfterRed: 30 }, builtIn: true }],
        unchanged: 1,
      });
    });

    it('never removes the break', () => {
      const { removed } = diffRoleList(RULES, ORDER, []);
      expect(removed.map((role) => role.name)).toEqual(['Short Roles', 'Table Topics Speech', 'Standard Speech', 'Grammarian']);
      expect(removed.map((role) => role.builtIn)).toEqual([true, true, true, false]);
    });

    it('lists changed and removed roles in the editor\'s order, and added ones in the text\'s', () => {
      const rows = rowsOf(['Zeta: 1-2 min', 'Grammarian: 3-4 min', 'Alpha: 2-3 min', 'Short Roles: 1-2 min'].join('\n'));
      const diff = diffRoleList(RULES, ORDER, rows);

      expect(diff.added.map((role) => role.name)).toEqual(['Zeta', 'Alpha']);
      expect(diff.changed.map((role) => role.name)).toEqual(['Short Roles', 'Grammarian']);
      expect(diff.removed.map((role) => role.name)).toEqual(['Table Topics Speech', 'Standard Speech']);
      expect(diff.unchanged).toBe(0);
    });

    it('fills in the default grace of a new role by its name', () => {
      const text = ['Table Topics Evaluation: 0:30 / 0:45 / 1:00', 'My Role: 1-2 min + 0:20', 'Custom: 0:30 / 0:45 / 1:00', 'My Other Role: 1-2 min'].join('\n');
      const { added } = diffRoleList(RULES, ORDER, rowsOf(text));
      expect(added.map(({ name, rules }) => [name, rules.graceAfterRed])).toEqual([
        ['Table Topics Evaluation', 15],
        ['My Role', 20],
        // A built-in's own grace, as the pre-fill leaves it out.
        ['Custom', 15],
        ['My Other Role', 30],
      ]);
    });

    it('counts a written grace equal to the role\'s own as no change', () => {
      const diff = diffRoleList(RULES, ORDER, rowsOf('Grammarian: 1:00 / 1:30 / 2:00 + 0:45'), { source: 'format' });
      expect(diff.changed).toEqual([]);
    });

    it('takes the first row for a role a text names twice', () => {
      const rows = [
        { name: 'Grammarian', green: 120, yellow: 150, red: 180 },
        { name: 'grammarian', green: 10, yellow: 20, red: 30 },
        { name: 'New One', green: 10, yellow: 20, red: 30 },
        { name: 'new-one', green: 40, yellow: 50, red: 60 },
      ];
      const diff = diffRoleList(RULES, ORDER, rows);
      expect(diff.changed.map((role) => role.to.green)).toEqual([120]);
      expect(diff.added.map((role) => [role.name, role.rules.green])).toEqual([['New One', 10]]);
    });
  });

  describe('a read by AI', () => {
    const ai = { source: 'ai' };

    it('never removes a role (AC-8), and counts the roles it leaves alone as unchanged', () => {
      const diff = diffRoleList(RULES, ORDER, [{ name: 'Ah Counter', green: 60, yellow: 90, red: 120, graceAfterRed: null }], ai);
      expect(diff.removed).toEqual([]);
      expect(diff.added).toHaveLength(1);
      expect(diff.unchanged).toBe(4);
    });

    it('keeps a role\'s own grace when the row gives none', () => {
      const diff = diffRoleList(RULES, ORDER, [{ name: 'Grammarian', green: 120, yellow: 150, red: 180, graceAfterRed: null }], ai);
      expect(diff.changed).toEqual([
        {
          name: 'Grammarian',
          from: { green: 60, yellow: 90, red: 120, graceAfterRed: 45 },
          to: { green: 120, yellow: 150, red: 180, graceAfterRed: 45 },
        },
      ]);
      // The same times with no grace change nothing.
      expect(diffRoleList(RULES, ORDER, [{ name: 'Grammarian', green: 60, yellow: 90, red: 120 }], ai).changed).toEqual([]);
    });

    it('leaves a role the user has unchanged when the text gives it no time (AC-9)', () => {
      const diff = diffRoleList(RULES, ORDER, [{ name: 'standard speech', green: null, yellow: null, red: null }], ai);
      expect(diff).toEqual({ added: [], changed: [], removed: [], unchanged: 4 });
    });

    it('adds a new role with no time with the Custom defaults, to check (AC-9)', () => {
      const diff = diffRoleList(
        RULES,
        ORDER,
        [
          { name: 'Toast', green: null, yellow: null, red: null },
          { name: 'Ah Counter', green: 60, yellow: 90, red: 120, graceAfterRed: null },
        ],
        ai
      );
      expect(diff.added).toEqual([
        { name: 'Toast', rules: { ...DEFAULT_CUSTOM_RULES }, checkTimes: true },
        { name: 'Ah Counter', rules: { green: 60, yellow: 90, red: 120, graceAfterRed: 30 }, checkTimes: false },
      ]);
    });
  });

  it('passes over a row naming the break, or with no name', () => {
    const rows = [
      { name: 'take a break', green: 60, yellow: 90, red: 120 },
      { name: '   ', green: 60, yellow: 90, red: 120 },
      null,
    ];
    expect(diffRoleList(RULES, ORDER, rows, { source: 'ai' })).toEqual({ added: [], changed: [], removed: [], unchanged: 4 });
  });

  it('works out nothing from nothing', () => {
    expect(diffRoleList({}, [], [])).toEqual({ added: [], changed: [], removed: [], unchanged: 0 });
    expect(diffRoleList(null, null, null)).toEqual({ added: [], changed: [], removed: [], unchanged: 0 });
  });
});

describe('applyRoleListDiff', () => {
  const state = () => ({
    ids: ['Short Roles', 'Grammarian', 'Standard Speech', '__new_1'],
    editedRules: {
      'Short Roles': { green: 30, yellow: 45, red: 60, graceAfterRed: 15 },
      Grammarian: { green: 60, yellow: 90, red: 120, graceAfterRed: 45, note: 'kept' },
      'Standard Speech': { green: 300, yellow: 360, red: 420, graceAfterRed: 30 },
      __new_1: { green: 30, yellow: 45, red: 60, graceAfterRed: 15 },
    },
    newRoleNames: { __new_1: '  Ah Counter ' },
    removedRoles: [],
  });
  const ids = (prefix) => {
    const made = [];
    return Object.assign(
      (index) => {
        const id = `__new_${prefix}_${index}`;
        made.push(id);
        return id;
      },
      { made }
    );
  };

  it('puts changed times into a saved role\'s row and a new row\'s, keeping the rest of the rules', () => {
    const out = applyRoleListDiff(
      state(),
      {
        changed: [
          { name: 'Grammarian', to: { green: 120, yellow: 150, red: 180, graceAfterRed: 30 } },
          { name: 'ah-counter', to: { green: 60, yellow: 90, red: 120, graceAfterRed: 30 } },
        ],
      },
      ids('x')
    );
    expect(out.editedRules.Grammarian).toEqual({ green: 120, yellow: 150, red: 180, graceAfterRed: 30, note: 'kept' });
    expect(out.editedRules.__new_1).toEqual({ green: 60, yellow: 90, red: 120, graceAfterRed: 30 });
    expect(out.newRoleNames).toEqual({ __new_1: '  Ah Counter ' });
    expect(out.removedRoles).toEqual([]);
  });

  it('adds new roles as new unsaved rows', () => {
    const newId = ids('x');
    const out = applyRoleListDiff(
      state(),
      {
        added: [
          { name: 'Toast', rules: { ...DEFAULT_CUSTOM_RULES }, checkTimes: true },
          { name: 'Keynote', rules: { green: 900, yellow: 1200, red: 1500, graceAfterRed: 30 }, checkTimes: false },
        ],
      },
      newId
    );
    expect(newId.made).toEqual(['__new_x_0', '__new_x_1']);
    expect(out.editedRules.__new_x_0).toEqual(DEFAULT_CUSTOM_RULES);
    expect(out.editedRules.__new_x_1).toEqual({ green: 900, yellow: 1200, red: 1500, graceAfterRed: 30 });
    expect(out.newRoleNames).toMatchObject({ __new_x_0: 'Toast', __new_x_1: 'Keynote' });
  });

  it('makes temp ids of its own when given none', () => {
    const out = applyRoleListDiff(state(), { added: [{ name: 'Toast', rules: { ...DEFAULT_CUSTOM_RULES } }] });
    const fresh = Object.keys(out.newRoleNames).filter((id) => id !== '__new_1');
    expect(fresh).toHaveLength(1);
    expect(fresh[0].startsWith('__new_')).toBe(true);
    expect(out.newRoleNames[fresh[0]]).toBe('Toast');
  });

  it('removes a new row outright, and lists a saved role for Save to remove (once)', () => {
    const before = { ...state(), removedRoles: ['Table Topics Speech'] };
    const out = applyRoleListDiff(
      before,
      { removed: [{ name: 'Ah Counter' }, { name: 'Standard Speech' }, { name: 'standard-speech' }, { name: 'Not Listed' }] },
      ids('x')
    );
    expect(out.editedRules).not.toHaveProperty('__new_1');
    expect(out.newRoleNames).toEqual({});
    expect(out.editedRules).not.toHaveProperty('Standard Speech');
    expect(out.removedRoles).toEqual(['Table Topics Speech', 'Standard Speech']);
  });

  it('takes a role removed earlier in this edit back, rather than adding a second row', () => {
    const before = { ...state(), removedRoles: ['Table Topics Speech', 'Ice Breaker'] };
    const newId = ids('x');
    const out = applyRoleListDiff(
      before,
      { added: [{ name: 'table topics speech', rules: { green: 60, yellow: 90, red: 150, graceAfterRed: 30 }, checkTimes: false }] },
      newId
    );
    expect(newId.made).toEqual([]);
    expect(out.removedRoles).toEqual(['Ice Breaker']);
    expect(out.editedRules['Table Topics Speech']).toEqual({ green: 60, yellow: 90, red: 150, graceAfterRed: 30 });
    expect(out.newRoleNames).toEqual({ __new_1: '  Ah Counter ' });
  });

  it('removes and then re-adds a role across two applies', () => {
    const removed = applyRoleListDiff(state(), { removed: [{ name: 'Grammarian' }] }, ids('a'));
    expect(removed.removedRoles).toEqual(['Grammarian']);

    // The editor stops listing a removed role, so the next diff sees it as new.
    const next = { ids: ['Short Roles', 'Standard Speech', '__new_1'], ...removed };
    const back = applyRoleListDiff(next, { added: [{ name: 'Grammarian', rules: { green: 60, yellow: 90, red: 120, graceAfterRed: 30 } }] }, ids('b'));
    expect(back.removedRoles).toEqual([]);
    expect(back.editedRules.Grammarian).toEqual({ green: 60, yellow: 90, red: 120, graceAfterRed: 30 });
    expect(Object.keys(back.newRoleNames)).toEqual(['__new_1']);
  });

  it('edits the row a name already has rather than adding a second of it', () => {
    const newId = ids('x');
    const out = applyRoleListDiff(state(), { added: [{ name: 'Grammarian', rules: { green: 1, yellow: 2, red: 3, graceAfterRed: 4 } }] }, newId);
    expect(newId.made).toEqual([]);
    expect(out.editedRules.Grammarian).toEqual({ green: 1, yellow: 2, red: 3, graceAfterRed: 4, note: 'kept' });
  });

  it('matches a name to the first row in the editor\'s order', () => {
    const before = {
      ids: ['__new_a', '__new_b'],
      editedRules: { __new_a: { green: 1, yellow: 2, red: 3 }, __new_b: { green: 1, yellow: 2, red: 3 } },
      newRoleNames: { __new_a: 'Toast', __new_b: 'toast' },
      removedRoles: [],
    };
    const out = applyRoleListDiff(before, { changed: [{ name: 'TOAST', to: { green: 10, yellow: 20, red: 30, graceAfterRed: 30 } }] }, ids('x'));
    expect(out.editedRules.__new_a.green).toBe(10);
    expect(out.editedRules.__new_b.green).toBe(1);
  });

  it('never changes the state it is given', () => {
    const deepFreeze = (value) => {
      if (value && typeof value === 'object') {
        Object.values(value).forEach(deepFreeze);
        Object.freeze(value);
      }
      return value;
    };
    const before = deepFreeze({ ...state(), removedRoles: ['Ice Breaker'] });
    const copy = JSON.parse(JSON.stringify(before));
    const out = applyRoleListDiff(
      before,
      {
        added: [
          { name: 'Toast', rules: { ...DEFAULT_CUSTOM_RULES } },
          { name: 'Ice Breaker', rules: { green: 240, yellow: 300, red: 360, graceAfterRed: 30 } },
        ],
        changed: [{ name: 'Grammarian', to: { green: 120, yellow: 150, red: 180, graceAfterRed: 30 } }],
        removed: [{ name: 'Ah Counter' }, { name: 'Short Roles' }],
      },
      ids('x')
    );
    expect(before).toEqual(copy);
    expect(out.editedRules).not.toBe(before.editedRules);
    expect(out.newRoleNames).not.toBe(before.newRoleNames);
    expect(out.removedRoles).not.toBe(before.removedRoles);
    expect(out.editedRules.Grammarian).not.toBe(before.editedRules.Grammarian);
    expect(out.removedRoles).toEqual(['Short Roles']);
  });

  it('takes an empty diff and an empty state', () => {
    expect(applyRoleListDiff({}, {}, ids('x'))).toEqual({ editedRules: {}, newRoleNames: {}, removedRoles: [] });
    expect(applyRoleListDiff(null, null)).toEqual({ editedRules: {}, newRoleNames: {}, removedRoles: [] });
  });
});

describe('from text to the editor: read, review and apply', () => {
  it('applies a pasted list as the user would have edited it by hand (AC-14)', () => {
    const rules = {
      'Short Roles': { green: 30, yellow: 45, red: 60, graceAfterRed: 15 },
      'Standard Speech': { green: 300, yellow: 360, red: 420, graceAfterRed: 30 },
      Grammarian: { green: 60, yellow: 90, red: 120, graceAfterRed: 30 },
    };
    const order = Object.keys(rules);
    const text = formatRoleList(rules, order).replace('Standard Speech: 5:00 / 6:00 / 7:00', 'Standard Speech: 5-8 min').replace('Grammarian: 1:00 / 1:30 / 2:00\n', '') + 'Ah Counter: 1–2 min\n';

    const read = readRoleList(text, order);
    expect(read).toMatchObject({ recognised: true, errors: [] });
    const diff = diffRoleList(rules, order, read.rows);
    const out = applyRoleListDiff({ ids: order, editedRules: rules, newRoleNames: {}, removedRoles: [] }, diff, (i) => `__new_t_${i}`);

    expect(out).toEqual({
      editedRules: {
        'Short Roles': { green: 30, yellow: 45, red: 60, graceAfterRed: 15 },
        'Standard Speech': { green: 300, yellow: 390, red: 480, graceAfterRed: 30 },
        __new_t_0: { green: 60, yellow: 90, red: 120, graceAfterRed: 30 },
      },
      newRoleNames: { __new_t_0: 'Ah Counter' },
      removedRoles: ['Grammarian'],
    });
  });
});
