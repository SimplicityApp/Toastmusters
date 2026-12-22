import { readFileSync } from 'node:fs';
import path from 'node:path';
import { readAgendaText, readAgendaLines, hasProjectRef } from '../agendaReader.js';
import { BREAK_ROLE, ROLE_OPTIONS } from '../timingRules.js';

// The two sample agendas at the repo root, the ones the demo and the e2e suite paste.
const demo = (name) => readFileSync(path.resolve(__dirname, '../../..', name), 'utf8');
const TABLE_DEMO = demo('demo-agenda-easyspeak.txt');
const LINES_DEMO = demo('demo-agenda-simple.txt');

const BUILT_INS = ROLE_OPTIONS;
// The dropdown a user with every built-in visible and two custom roles sees.
const ROLES = [...ROLE_OPTIONS, 'Keynote Speaker', 'Closing Remarks'];
// A club that removed every built-in role and made its own.
const OWN_ONLY = ['Speech 5-7', 'Evaluation', 'General Evaluator', 'Grammarian', 'ah-counter', '1min Role', BREAK_ROLE];

/** What a text reads as: [name, role, role as written] per row. */
const rows = (text, roles = BUILT_INS, options) => readAgendaText(text, roles, options).items.map((item) => [item.name, item.role, item.roleText]);
const names = (text, roles = BUILT_INS) => readAgendaText(text, roles).items.map((item) => item.name);
const NOTHING = { ok: false, items: [], leftOut: 0, unused: 0 };

describe('readAgendaText: the role a row gets', () => {
  it('is the role in the user\'s list with the name the agenda uses, and no other', () => {
    expect(rows('Bob (Ice Breaker)\nCarol (Standard Speech)\nDan (Keynote)')).toEqual([
      ['Bob', 'Ice Breaker', 'Ice Breaker'],
      ['Carol', 'Standard Speech', 'Standard Speech'],
      ['Dan', null, 'Keynote'],
    ]);
  });

  it('takes the name in any spelling of case and separators', () => {
    for (const written of ['ICE BREAKER', 'ice-breaker', 'Ice+Breaker', 'ice*breaker', 'IceBreaker', 'ICEBREAKER', ' ice   breaker ']) {
      expect([written, rows(`Bob (${written})`)[0][1]]).toEqual([written, 'Ice Breaker']);
    }
    expect(rows('Bob (AROLESEPARATEDWITHBLANK)', ['a role separated with blank'])).toEqual([
      ['Bob', 'a role separated with blank', 'AROLESEPARATEDWITHBLANK'],
    ]);
    // A misspelling is another name.
    expect(rows('Bob (a-role-separeted-with-blank)', ['a role separated with blank'])[0][1]).toBeNull();
  });

  it('never comes from the default roles when the user no longer has them, or has others', () => {
    const withoutIceBreaker = BUILT_INS.filter((role) => role !== 'Ice Breaker');
    expect(rows('Ana (Ice Breaker)\nBen (Standard Speech)', withoutIceBreaker)).toEqual([
      ['Ana', null, 'Ice Breaker'],
      ['Ben', 'Standard Speech', 'Standard Speech'],
    ]);
    expect(rows('Ana (Ice Breaker)\nBen (Speech 5-7)', OWN_ONLY)).toEqual([
      ['Ana', null, 'Ice Breaker'],
      ['Ben', 'Speech 5-7', 'Speech 5-7'],
    ]);
    expect(rows('Ana (Ice Breaker)', [])).toEqual([['Ana', null, 'Ice Breaker']]);
    expect(rows('Ana (Ice Breaker)', null)).toEqual([['Ana', null, 'Ice Breaker']]);
    expect(readAgendaText('Ana (Ice Breaker)').items[0].role).toBeNull();
  });

  it('is not guessed from a word the agenda uses for it: "1st Speaker" is not Standard Speech', () => {
    // Until the reader was made one, an agenda's own words were mapped onto the default roles.
    const text = '1st Speaker\tSarah Chen\n1st Evaluator\tEmily Brown\nGeneral Evaluator\tMichael Lee\nGrammarian\tPriya Sharma';
    expect(rows(text)).toEqual([
      ['Sarah Chen', null, '1st Speaker'],
      ['Emily Brown', null, '1st Evaluator'],
      ['Michael Lee', null, 'General Evaluator'],
      ['Priya Sharma', null, 'Grammarian'],
    ]);
    expect(rows(text, [...BUILT_INS, '1st Speaker', 'general-evaluator', 'GRAMMARIAN'])).toEqual([
      ['Sarah Chen', '1st Speaker', '1st Speaker'],
      ['Emily Brown', null, '1st Evaluator'],
      ['Michael Lee', 'general-evaluator', 'General Evaluator'],
      ['Priya Sharma', 'GRAMMARIAN', 'Grammarian'],
    ]);
    // Nothing looser than the name: a role called "Speaker" is not "1st Speaker".
    expect(rows(text, ['Speaker', 'Speech', 'Evaluator', 'Evaluation', 'General Evaluation Report']).map((row) => row[1])).toEqual([null, null, null, null]);
  });

  it('is not taken from the speech details either', () => {
    const text = '1st Speaker\tSarah Chen\nIcebreaker (#1 Pathways: Ice Breaker, Dynamic Leadership)\n(4:00-6:00 min)';
    expect(rows(text)).toEqual([['Sarah Chen', null, '1st Speaker']]);
  });

  it('gives each item a name, a role and the role as written, and nothing else', () => {
    expect(readAgendaText('1st Speaker\tAlice', ['1st Speaker'])).toEqual({
      ok: true,
      items: [{ name: 'Alice', role: '1st Speaker', roleText: '1st Speaker' }],
      leftOut: 0,
      unused: 0,
    });
  });
});

describe('readAgendaText: one speaker per line, the role in brackets', () => {
  it('reads "Person (A)" as Person with role A', () => {
    expect(rows('Person (A)', ['A'])).toEqual([['Person', 'A', 'A']]);
  });

  it('keeps the role text as written', () => {
    expect(rows('Cam-Ly ( opening   REMARKS )', ['Opening Remarks'])).toEqual([['Cam-Ly', 'Opening Remarks', 'opening   REMARKS']]);
    expect(rows('B (keynote speaker)', ROLES)[0][1]).toBe('Keynote Speaker');
    expect(rows('Q (q & a)', ['Q&A'])[0][1]).toBe('Q&A');
  });

  it('reads the role from the last bracket group, and takes every group out of the name', () => {
    expect(rows('Cam-Ly (VPE) (A)', ['A'])).toEqual([['Cam-Ly', 'A', 'A']]);
    expect(rows('Cam-Ly (VPE) - Opening (Opening)', ['Opening'])[0][0]).toBe('Cam-Ly  - Opening');
  });

  it('does not take a length in brackets for the role', () => {
    expect(rows('Bob (Ice Breaker) (4-6 min)\nCarol (Standard Speech) (5:00-7:00 min)\nDan (Speech Evaluation) (3 min)')).toEqual([
      ['Bob', 'Ice Breaker', 'Ice Breaker'],
      ['Carol', 'Standard Speech', 'Standard Speech'],
      ['Dan', 'Speech Evaluation', 'Speech Evaluation'],
    ]);
  });

  it('reads each line on its own and skips blank lines', () => {
    expect(rows('Person (A)\nBob (Ice Breaker)\n\n  Carol (B)  ', ['A', 'B', 'Ice Breaker'])).toEqual([
      ['Person', 'A', 'A'],
      ['Bob', 'Ice Breaker', 'Ice Breaker'],
      ['Carol', 'B', 'B'],
    ]);
  });

  it('reads the demo "Name (Role)" agenda', () => {
    expect(readAgendaText(LINES_DEMO, BUILT_INS)).toEqual({
      ok: true,
      leftOut: 0,
      unused: 0,
      items: [
        { name: 'Sarah Chen', role: 'Ice Breaker', roleText: 'Ice Breaker' },
        { name: 'James Wilson', role: 'Standard Speech', roleText: 'Standard Speech' },
        { name: 'Maria Garcia', role: 'Standard Speech', roleText: 'Standard Speech' },
        { name: 'David Kim', role: 'Table Topics Speech', roleText: 'Table Topics Speech' },
        { name: 'Lisa Zhang', role: 'Table Topics Speech', roleText: 'Table Topics Speech' },
        { name: 'Ryan Patel', role: 'Table Topics Speech', roleText: 'Table Topics Speech' },
        { name: 'Emily Brown', role: 'Speech Evaluation', roleText: 'Speech Evaluation' },
        { name: 'Alex Thompson', role: 'Speech Evaluation', roleText: 'Speech Evaluation' },
        { name: 'Michael Lee', role: 'General Evaluation', roleText: 'General Evaluation' },
      ],
    });
  });

  describe('no guessing (#91)', () => {
    it.each([
      ['Alex (Table Topics)', 'Table Topics'],
      ['C (Keynote)', 'Keynote'],
      ['D (Speaker)', 'Speaker'],
      ['Lee (Moment of Reflection)', 'Moment of Reflection'],
      ['G (Toastmaster of the Evening)', 'Toastmaster of the Evening'],
      ['Yu (Closing Remarks - 2 min)', 'Closing Remarks - 2 min'], // a role plus extra words
      ['H (Educational Talk)', 'Educational Talk'],
    ])('%s needs a role; its text is kept as written', (line, roleText) => {
      expect(rows(line, ROLES)).toEqual([[line.slice(0, line.indexOf(' (')), null, roleText]]);
    });

    it('never takes a role from a word in the name when the brackets give one (#90)', () => {
      expect(rows('Dominique - General Evaluation (Table Topics)', ROLES)).toEqual([['Dominique - General Evaluation', null, 'Table Topics']]);
      expect(rows('Tim Timer (Standard Speech)', [...ROLES, 'Timer'])).toEqual([['Tim Timer', 'Standard Speech', 'Standard Speech']]);
      expect(rows('Sam (General Evaluator)\nToastmaster Rachel (Ice Breaker)', ROLES)).toEqual([
        ['Sam', null, 'General Evaluator'],
        ['Toastmaster Rachel', 'Ice Breaker', 'Ice Breaker'],
      ]);
    });

    it('treats empty brackets as no role', () => {
      expect(rows('Sarah ()', ROLES)).toEqual([['Sarah', null, '']]);
      expect(rows('Sarah (   )', ROLES)).toEqual([['Sarah', null, '']]);
    });
  });

  describe('lines with no brackets', () => {
    it('gives a line that is a role name that role, and keeps it as the name', () => {
      expect(rows('A', ['A'])).toEqual([['A', 'A', 'A']]);
      expect(rows('take a break', [BREAK_ROLE])).toEqual([['take a break', BREAK_ROLE, 'take a break']]);
      // A break between speakers stays a row of its own; it is nobody's role.
      expect(rows('Alice\nBob\nTake a Break\nCarol', [...BUILT_INS, BREAK_ROLE])).toEqual([
        ['Alice', null, ''],
        ['Bob', null, ''],
        ['Take a Break', BREAK_ROLE, 'Take a Break'],
        ['Carol', null, ''],
      ]);
    });

    it('never takes the break for the role of the line under it', () => {
      expect(rows('Take a Break\nCarol', [...BUILT_INS, BREAK_ROLE])).toEqual([
        ['Take a Break', BREAK_ROLE, 'Take a Break'],
        ['Carol', null, ''],
      ]);
    });

    it('gives any other line no role and an empty role text', () => {
      expect(rows('Alice', ROLES)).toEqual([['Alice', null, '']]);
      expect(rows('Coffee break', [...ROLES, BREAK_ROLE])).toEqual([['Coffee break', null, '']]);
    });

    it('takes a title line along with the bracketed lines', () => {
      expect(rows('Meeting 12 Nov\nJohn (Ice Breaker)\nSarah (Standard Speech)')).toEqual([
        ['Meeting 12 Nov', null, ''],
        ['John', 'Ice Breaker', 'Ice Breaker'],
        ['Sarah', 'Standard Speech', 'Standard Speech'],
      ]);
    });
  });

  describe('speaker names', () => {
    it('names a bracket-only line "Speaker N", counted by non-blank line', () => {
      expect(rows('(Ice Breaker)', ROLES)).toEqual([['Speaker 1', 'Ice Breaker', 'Ice Breaker']]);
      expect(rows('Alice\n\n(Ice Breaker)', ROLES)[1][0]).toBe('Speaker 2');
    });
  });
});

describe('readAgendaText: one speaker per line, the role set off by anything else', () => {
  it.each([
    ['Bob - Ice Breaker'],
    ['Bob – Ice Breaker'],
    ['Bob — Ice Breaker'],
    ['Ice Breaker - Bob'],
    ['Ice Breaker: Bob'],
    ['Ice Breaker:Bob'],
    ['Bob | Ice Breaker'],
    ['Bob, Ice Breaker'],
    ['Bob; Ice Breaker'],
    ['Bob / Ice Breaker'],
    ['Bob + ice-breaker'],
    ['Bob * ICEBREAKER'],
    ['Bob = Ice Breaker'],
    ['Bob => Ice Breaker'],
    ['Bob [Ice Breaker]'],
    ['Bob {Ice Breaker}'],
    ['Bob\tIce Breaker'],
    ['Ice Breaker    Bob'],
  ])('reads "%s" as Bob, Ice Breaker', (line) => {
    const [[name, role]] = rows(`${line}\nCarol (Standard Speech)`);
    expect([name, role]).toEqual(['Bob', 'Ice Breaker']);
  });

  it('keeps the role as the line wrote it', () => {
    expect(rows('Bob * ICEBREAKER')).toEqual([['Bob', 'Ice Breaker', 'ICEBREAKER']]);
    expect(rows('Dominique - General Evaluation')).toEqual([['Dominique', 'General Evaluation', 'General Evaluation']]);
  });

  it('does not split at a hyphen inside a name', () => {
    expect(rows('Cam-Ly - Opening', ['Opening', 'Ly'])).toEqual([['Cam-Ly', 'Opening', 'Opening']]);
    expect(rows('Jean-Luc', ['Luc'])).toEqual([['Jean-Luc', null, '']]);
  });

  it('leaves a line whole when neither part is a role, or both are', () => {
    // Which part would be the role? Nothing says, so nothing is taken.
    expect(rows('Carol - Keynote Address')).toEqual([['Carol - Keynote Address', null, '']]);
    expect(rows('Smith, John')).toEqual([['Smith, John', null, '']]);
    expect(rows('Ice Breaker - Standard Speech')).toEqual([['Ice Breaker - Standard Speech', null, '']]);
    // A role plus extra words is not that role.
    expect(rows('Yu - Closing Remarks - 2 min', ROLES)).toEqual([['Yu - Closing Remarks - 2 min', null, '']]);
  });

  it('leaves a line whole when its two ends name different roles', () => {
    expect(rows('Ice Breaker - Bob - Standard Speech')).toEqual([['Ice Breaker - Bob - Standard Speech', null, '']]);
  });

  it('lets the brackets win over a role elsewhere in the line', () => {
    expect(rows('Dominique - General Evaluation (Table Topics)')).toEqual([['Dominique - General Evaluation', null, 'Table Topics']]);
  });

  it('reads past a length in brackets', () => {
    expect(rows('Bob - Ice Breaker (4-6 min)')).toEqual([['Bob', 'Ice Breaker', 'Ice Breaker']]);
  });

  it('sets a role apart that it knows for a role, though the user has none of that name', () => {
    expect(rows('Speaker 1: Bob\nSpeaker 2: Carol\nGrammarian - Priya\n2nd Evaluator | Dan')).toEqual([
      ['Bob', null, 'Speaker 1'],
      ['Carol', null, 'Speaker 2'],
      ['Priya', null, 'Grammarian'],
      ['Dan', null, '2nd Evaluator'],
    ]);
  });

  describe('with only a space between name and role', () => {
    it('reads it when three lines or more, and most of them, end with one of the user\'s roles, or begin with one', () => {
      expect(rows('John Doe Ice Breaker\nSarah Smith Standard Speech\nMike Lee speech evaluation\nAnna Bell')).toEqual([
        ['John Doe', 'Ice Breaker', 'Ice Breaker'],
        ['Sarah Smith', 'Standard Speech', 'Standard Speech'],
        ['Mike Lee', 'Speech Evaluation', 'speech evaluation'],
        ['Anna Bell', null, ''],
      ]);
      expect(rows('Ice Breaker John Doe\nStandard Speech Sarah Smith\nIceBreaker Bob')).toEqual([
        ['John Doe', 'Ice Breaker', 'Ice Breaker'],
        ['Sarah Smith', 'Standard Speech', 'Standard Speech'],
        ['Bob', 'Ice Breaker', 'IceBreaker'],
      ]);
    });

    it('takes no role from a name that happens to end in a role', () => {
      const roles = [...BUILT_INS, 'Timer', 'Counter', 'Toast'];
      expect(rows('Alice Johnson\nTim Timer\nBob Stone\nSarah Counter\nCarol King', roles)).toEqual([
        ['Alice Johnson', null, ''],
        ['Tim Timer', null, ''],
        ['Bob Stone', null, ''],
        ['Sarah Counter', null, ''],
        ['Carol King', null, ''],
      ]);
      expect(rows('Tim Timer', roles)).toEqual([['Tim Timer', null, '']]);
      expect(rows('Tim Timer\nGrace Toast', roles)).toEqual([
        ['Tim Timer', null, ''],
        ['Grace Toast', null, ''],
      ]);
    });
  });

  it('does not take a line for a role line because it begins with a counted role', () => {
    // "1st Speaker: Alice" is a role and a name, not a role with Bob Stone under it.
    expect(rows('1st Speaker: Alice\nBob Stone (Ice Breaker)')).toEqual([
      ['Alice', null, '1st Speaker'],
      ['Bob Stone', 'Ice Breaker', 'Ice Breaker'],
    ]);
  });

  it('passes over a line that is only a length or a project', () => {
    expect(rows('Bob (Ice Breaker)\n(4-6 min)\nCarol (Standard Speech)\n(#2 Pathways: Evaluation and Feedback)')).toEqual([
      ['Bob', 'Ice Breaker', 'Ice Breaker'],
      ['Carol', 'Standard Speech', 'Standard Speech'],
    ]);
  });

  it('reads a plain list of names: every row then needs a role', () => {
    expect(readAgendaText('Alice Johnson\nBob\n\nCarol - Ice Breaker', BUILT_INS)).toEqual({
      ok: true,
      leftOut: 0,
      unused: 0,
      items: [
        { name: 'Alice Johnson', role: null, roleText: '' },
        { name: 'Bob', role: null, roleText: '' },
        { name: 'Carol', role: 'Ice Breaker', roleText: 'Ice Breaker' },
      ],
    });
  });
});

describe('readAgendaText: a table of roles and names', () => {
  const SPEAKER_WITH_DETAILS = ['1st Speaker\tSarah Chen', 'Icebreaker (#1 Pathways: Ice Breaker, Dynamic Leadership)', '(4:00-6:00 min)', ''];

  it('reads role and name in two cells, by tab or by wide spaces', () => {
    expect(rows('1st Speaker\tAlice\n2nd Speaker\tBob')).toEqual([
      ['Alice', null, '1st Speaker'],
      ['Bob', null, '2nd Speaker'],
    ]);
    expect(rows('1st Speaker    Alice\n1st Evaluator  Bob')).toEqual([
      ['Alice', null, '1st Speaker'],
      ['Bob', null, '1st Evaluator'],
    ]);
    expect(rows('General Evaluator\tCarol')).toEqual([['Carol', null, 'General Evaluator']]);
  });

  it('reads the role on one line and the name on the next', () => {
    expect(rows('1st Speaker\nAlice\n1st Evaluator\nBob')).toEqual([
      ['Alice', null, '1st Speaker'],
      ['Bob', null, '1st Evaluator'],
    ]);
    expect(rows('Ice Breaker\nSarah Chen\nStandard Speech\nJames Wilson')).toEqual([
      ['Sarah Chen', 'Ice Breaker', 'Ice Breaker'],
      ['James Wilson', 'Standard Speech', 'Standard Speech'],
    ]);
  });

  it('reads the demo table: nine rows in the order of the agenda, five left out', () => {
    expect(readAgendaText(TABLE_DEMO, BUILT_INS)).toEqual({
      ok: true,
      leftOut: 5,
      unused: 0,
      items: [
        { name: 'Priya Sharma', role: null, roleText: 'Grammarian' },
        // The "(4:00-6:00 min)" under each speaker is kept with the row: no role, so a new role would be timed by it (#241).
        { name: 'Sarah Chen', role: null, roleText: '1st Speaker', slotLength: { min: 240, max: 360 } },
        { name: 'James Wilson', role: null, roleText: '2nd Speaker', slotLength: { min: 300, max: 420 } },
        { name: 'Maria Garcia', role: null, roleText: '3rd Speaker', slotLength: { min: 300, max: 420 } },
        { name: 'Emily Brown', role: null, roleText: '1st Evaluator' },
        { name: 'Alex Thompson', role: null, roleText: '2nd Evaluator' },
        { name: 'Natalie Foster', role: null, roleText: '3rd Evaluator' },
        { name: 'Michael Lee', role: null, roleText: 'General Evaluator' },
        { name: 'Jordan Blake', role: null, roleText: 'Ah Counter' },
      ],
    });
  });

  it('puts the rows of that table on the user\'s own roles of those names', () => {
    expect(rows(TABLE_DEMO, OWN_ONLY)).toEqual([
      ['Priya Sharma', 'Grammarian', 'Grammarian'],
      ['Sarah Chen', null, '1st Speaker'],
      ['James Wilson', null, '2nd Speaker'],
      ['Maria Garcia', null, '3rd Speaker'],
      ['Emily Brown', null, '1st Evaluator'],
      ['Alex Thompson', null, '2nd Evaluator'],
      ['Natalie Foster', null, '3rd Evaluator'],
      ['Michael Lee', 'General Evaluator', 'General Evaluator'],
      ['Jordan Blake', 'ah-counter', 'Ah Counter'],
    ]);
  });

  it('reads any role table, whatever its roles are called', () => {
    // A club's own table. Its roles are none of the user's, so each row asks for one.
    const table = ['Role\tName', 'Toastmaster\tAlice', 'Speaker 1\tBob', 'Speaker 2\tCarol', 'Evaluator 1\tDan', 'General Evaluator\tFrank', 'Hark Master\tGrace'].join('\n');
    expect(readAgendaText(table, BUILT_INS)).toEqual({
      ok: true,
      leftOut: 1,
      unused: 0,
      items: [
        { name: 'Bob', role: null, roleText: 'Speaker 1' },
        { name: 'Carol', role: null, roleText: 'Speaker 2' },
        { name: 'Dan', role: null, roleText: 'Evaluator 1' },
        { name: 'Frank', role: null, roleText: 'General Evaluator' },
        { name: 'Grace', role: null, roleText: 'Hark Master' },
      ],
    });
    // Speakers with no number, among rows it can tell the role column from.
    expect(rows('Toastmaster\tAlice\nTimer\tBob\nSpeaker\tCarol\nSpeaker\tDan\nEvaluator\tErin')).toEqual([
      ['Carol', null, 'Speaker'],
      ['Dan', null, 'Speaker'],
      ['Erin', null, 'Evaluator'],
    ]);
  });

  it('reads the name first when that is how the table has it', () => {
    expect(rows('Name\tRole\nAlice\tOpening\nBob\tIce Breaker')).toEqual([
      ['Alice', null, 'Opening'],
      ['Bob', 'Ice Breaker', 'Ice Breaker'],
    ]);
    expect(rows('Alice\tIce Breaker\nBob\tStandard Speech\nCarol\tWord of the Day')).toEqual([
      ['Alice', 'Ice Breaker', 'Ice Breaker'],
      ['Bob', 'Standard Speech', 'Standard Speech'],
      ['Carol', null, 'Word of the Day'],
    ]);
  });

  it('knows a table by the lines printed above it', () => {
    expect(rows('Actual Meeting Roles\nGrammarian\tGrace Lee')).toEqual([['Grace Lee', null, 'Grammarian']]);
    expect(rows('Role\tCL\tPresenter\n1st Speaker\tAlice')).toEqual([['Alice', null, '1st Speaker']]);
    expect(rows('Actual Meeting Roles\nRole\tCL\tPresenter\n1st Speaker\t\tSarah Chen\nGrammarian\tCL2\tPriya Sharma')).toEqual([
      ['Sarah Chen', null, '1st Speaker'],
      ['Priya Sharma', null, 'Grammarian'],
    ]);
    expect(rows('Role\tName\nOpening\tJane Doe')).toEqual([['Jane Doe', null, 'Opening']]);
  });

  it('takes one "1st Speaker" row as enough, however many lines of details follow it', () => {
    expect(rows(SPEAKER_WITH_DETAILS.join('\n'))).toEqual([['Sarah Chen', null, '1st Speaker']]);
    const block = (ordinal, name) =>
      [
        `${ordinal} Speaker\t${name}`,
        'Title of the speech (#1 Pathways: Something, Dynamic Leadership)',
        '(5:00-7:00 min)',
        'Deliver a speech that does a thing',
        'Previous Evaluators',
        'user1 12 Jan',
        'user2 3 Feb',
      ].join('\n');
    expect(names([block('1st', 'A One'), block('2nd', 'B Two'), block('3rd', 'C Three')].join('\n'))).toEqual(['A One', 'B Two', 'C Three']);
  });

  it('takes one "1st Speaker" for a table among any number of lines it can make nothing of', () => {
    // Four lines of notes to one row: by its share of the text alone this would be a list of five names.
    const text = ['1st Speaker\tSarah Chen', 'My Journey', 'A talk about moving', 'Second line of notes', 'Bring the slides'].join('\n');
    expect(rows(text)).toEqual([['Sarah Chen', null, '1st Speaker']]);
    expect(rows(['1st Speaker', 'Sarah Chen', 'My Journey', 'A talk about moving', 'Second line of notes', 'Bring the slides'].join('\n'))).toEqual([
      ['Sarah Chen', null, '1st Speaker'],
    ]);
  });

  it('does not read a line of a table by its wide spaces alone', () => {
    // A slip of the keyboard in a title is not a role and a name.
    const text = ['1st Speaker\tSarah Chen', 'My  Journey', '1st Evaluator\tEmily Brown'].join('\n');
    expect(names(text)).toEqual(['Sarah Chen', 'Emily Brown']);
  });

  it('does not take a line that describes a speech, or an earlier evaluator, for a name', () => {
    expect(names('Grammarian\nDeliver a speech that does a thing\n1st Speaker\nAlice')).toEqual(['Alice']);
    expect(names('1st Speaker\nAlice\nGrammarian\nPrevious Evaluators\njsmith 12 Jan\n3 Feb\n1st Evaluator\nBob')).toEqual(['Alice', 'Bob']);
  });

  it('does not take a row for the details of the row above it', () => {
    const text = [...SPEAKER_WITH_DETAILS, '3rd Evaluator\tNatalie Foster', 'General Evaluator\tMichael Lee'].join('\n');
    expect(rows(text)).toEqual([
      ['Sarah Chen', null, '1st Speaker'],
      ['Natalie Foster', null, '3rd Evaluator'],
      ['Michael Lee', null, 'General Evaluator'],
    ]);
    const spaced = [...SPEAKER_WITH_DETAILS, '3rd Evaluator    Natalie Foster', 'General Evaluator    Michael Lee'].join('\n');
    expect(names(spaced)).toEqual(['Sarah Chen', 'Natalie Foster', 'Michael Lee']);
    expect(names(['2nd Speaker\tJames Wilson', 'Speaking is Fun (#2 Pathways: Evaluation and Feedback, Effective Coaching)'].join('\n'))).toEqual(['James Wilson']);
  });

  it('does not take a speech title for a role because it holds a role word', () => {
    const text = ['1st Speaker', 'Sarah Chen', 'My Most Humorous Moment', '(#1 Pathways: Ice Breaker, Dynamic Leadership)', '', '1st Evaluator', 'Emily Brown'].join('\n');
    expect(names(text)).toEqual(['Sarah Chen', 'Emily Brown']);
    const toast = ['1st Speaker', 'Sarah Chen', 'A Toast to Failure', '(5:00-7:00 min)', '1st Evaluator', 'Emily Brown'].join('\n');
    expect(names(toast)).toEqual(['Sarah Chen', 'Emily Brown']);
  });

  it('does not read a role name on a line of its own, with no name under it, as a role', () => {
    // "Opening" is one of the user's roles, and also the title of the first speech.
    const text = ['1st Speaker', 'Sarah Chen', 'Opening', '(#1 Pathways: Ice Breaker, Dynamic Leadership)', '', '1st Evaluator', 'Emily Brown'].join('\n');
    expect(names(text, [...BUILT_INS, 'Opening'])).toEqual(['Sarah Chen', 'Emily Brown']);
  });

  it('reads a role it has no word for', () => {
    const agenda = ['1st Speaker\tSarah Chen', 'Joke Master\tSam Lee', 'Word of the Day\tLee Wong', '1st Evaluator\tEmily Brown'].join('\n');
    expect(rows(agenda, [...BUILT_INS, 'joke-master'])).toEqual([
      ['Sarah Chen', null, '1st Speaker'],
      ['Sam Lee', 'joke-master', 'Joke Master'],
      ['Lee Wong', null, 'Word of the Day'],
      ['Emily Brown', null, '1st Evaluator'],
    ]);
    expect(rows('1st Speaker\nSarah Chen\nJoke Master\nSam Lee\n1st Evaluator\nEmily Brown', ['Joke Master'])).toEqual([
      ['Sarah Chen', null, '1st Speaker'],
      ['Sam Lee', 'Joke Master', 'Joke Master'],
      ['Emily Brown', null, '1st Evaluator'],
    ]);
    expect(rows('Joke Master    Sam Lee', ['Joke Master'])).toEqual([['Sam Lee', 'Joke Master', 'Joke Master']]);
  });

  describe.each([
    ['Moment of Humor'],
    ['Moment of Humour'],
    ['MOMENT OF HUMOR'],
    ['Ah Counter'],
    ['Ah-Counter'],
    ['Public Speaking Tip'],
    ['Moment of Reflection'],
    ['Toast'],
  ])('a "%s" row', (written) => {
    it('is read in each layout, with the role as the agenda wrote it', () => {
      expect(rows(`${written}\tDana Reyes`)).toEqual([['Dana Reyes', null, written]]);
      expect(rows(`${written}    Dana Reyes`)).toEqual([['Dana Reyes', null, written]]);
      expect(rows(`${written}\nDana Reyes`)).toEqual([['Dana Reyes', null, written]]);
      expect(rows(`1st Speaker\nAlice\n${written}\nDana Reyes\n1st Evaluator\nBob`).map((row) => row[0])).toEqual(['Alice', 'Dana Reyes', 'Bob']);
    });
  });

  describe('a role with nobody in it yet', () => {
    it('does not take the row below it as its name', () => {
      expect(names(['1st Speaker\tSarah Chen', 'Ah Counter\t', 'General Evaluator\tMichael Lee'].join('\n'))).toEqual(['Sarah Chen', 'Michael Lee']);
      expect(names(['Grammarian\t', 'Sergeant at Arms\tChris Nguyen', '1st Speaker\tSarah Chen'].join('\n'))).toEqual(['Sarah Chen']);
    });

    it('does not take the role line below it as its name', () => {
      expect(rows('Grammarian\nGeneral Evaluator\nMichael Lee')).toEqual([['Michael Lee', null, 'General Evaluator']]);
      expect(rows('Grammarian\nAh Counter\nGeneral Evaluator\nMichael Lee')).toEqual([['Michael Lee', null, 'General Evaluator']]);
      expect(rows('Grammarian\t\nAh Counter\t\nGeneral Evaluator\tMichael Lee')).toEqual([['Michael Lee', null, 'General Evaluator']]);
      expect(names('1st Speaker\nAlice\nGrammarian\nGeneral Evaluator\nMichael Lee\n1st Evaluator\nBob')).toEqual(['Alice', 'Michael Lee', 'Bob']);
    });

    it.each([
      ['General Evaluator', 1, 0],
      ['Grammarian', 1, 0],
      ['grammarian', 1, 0],
      ['Toast', 1, 0],
      ['Moment of Humour', 1, 0],
      ['Moment of Humor', 1, 0],
      ['Moment of Reflection', 1, 0],
      ['Ah Counter', 1, 0],
      ['Ah-Counter', 1, 0],
      ['Public Speaking Tip', 1, 0],
      ['2nd Grammarian', 1, 0],
      ['Speaker 2', 1, 0],
      // A role the timer does not time is a role line too: Pat Lee has it, and is left out.
      ['Toastmaster', 0, 1],
      ['Chairperson', 0, 1],
      ['Timer', 0, 1],
      ['Table Topics Master', 0, 1],
      ['Sergeant at Arms', 0, 1],
      ['Sergeant-at-Arms', 0, 1],
      ['2nd Sergeant at Arms', 0, 1],
    ])('reads "%s" on the line below it as a role, not as its name', (wording, found, leftOut) => {
      const read = readAgendaText(`1st Speaker\n${wording}\nPat Lee`, BUILT_INS);
      expect(read.items.map((item) => [item.name, item.roleText])).toEqual(found ? [['Pat Lee', wording]] : []);
      expect(read.leftOut).toBe(leftOut);
    });

    // The whole line has to be the role. A word of one in a name, first or last, is a person.
    it.each(['Tim Timer', 'John Timerman', 'Timerman, John', 'Sarah Counter', 'Grace Toast', 'Arthur Sergeant'])(
      'still takes "%s" as the name of the role above it',
      (name) => {
        expect(rows(`1st Speaker\n${name}`)).toEqual([[name, null, '1st Speaker']]);
        expect(rows(`Grammarian\n${name}\n1st Evaluator\nBob`)).toEqual([
          [name, null, 'Grammarian'],
          ['Bob', null, '1st Evaluator'],
        ]);
      }
    );

    describe('beside one of the user\'s own roles', () => {
      const mine = [...BUILT_INS, 'Joke Master', 'Word of the Day'];

      it('reads each name under its own role', () => {
        expect(rows('Grammarian\nJoke Master\nSam Lee', mine)).toEqual([['Sam Lee', 'Joke Master', 'Joke Master']]);
        expect(rows('1st Speaker\nJOKE-MASTER\nSam Lee', mine)).toEqual([['Sam Lee', 'Joke Master', 'JOKE-MASTER']]);
        expect(rows('Joke Master\nGrammarian\nPriya Sharma', mine)).toEqual([['Priya Sharma', null, 'Grammarian']]);
        expect(rows('Joke Master\nWord of the Day\nLee Wong', mine)).toEqual([['Lee Wong', 'Word of the Day', 'Word of the Day']]);
      });

      it('takes a role of the user\'s with nobody in it for no one\'s name', () => {
        const alice = [['Alice', null, '1st Speaker']];
        expect(rows('Grammarian\nJoke Master\n1st Speaker\nAlice', mine)).toEqual(alice);
        expect(rows('Grammarian\nJoke Master\nWord of the Day\n1st Speaker\nAlice', mine)).toEqual(alice);
        expect(rows('Grammarian\t\nJoke Master\t\n1st Speaker\tAlice', mine)).toEqual(alice);
      });

      it('puts nobody on the role above it by a guess', () => {
        // One of the user's roles is read as a role only with a name right under it. After the blank
        // line Sam Lee could be the Joke Master: the Grammarian, with a role line under it, has nobody.
        expect(rows('1st Speaker\nAlice\nGrammarian\nJoke Master\n\nSam Lee', mine)).toEqual([['Alice', null, '1st Speaker']]);
      });

      it('still takes a name that only has a word of one of the user\'s roles in it', () => {
        const roles = [...BUILT_INS, 'Counter', 'Master', 'Joke Master'];
        expect(rows('1st Speaker\nSarah Counter', roles)).toEqual([['Sarah Counter', null, '1st Speaker']]);
        expect(rows('Joke Master\nJoe Master', roles)).toEqual([['Joe Master', 'Joke Master', 'Joke Master']]);
      });
    });
  });

  it('reads Windows line endings', () => {
    expect(names('1st Speaker\tAlice\r\n2nd Speaker\tBob\r\n')).toEqual(['Alice', 'Bob']);
  });

  it('reads a table the same with its blank lines taken out', () => {
    const blank = TABLE_DEMO.split('\n').filter((line) => line.trim()).join('\n');
    expect(readAgendaText(blank, OWN_ONLY)).toEqual(readAgendaText(TABLE_DEMO, OWN_ONLY));
    const spaced = '1st Speaker\tAlice\n\n2nd Speaker\tBob\n\nJoke Master\tSam Lee\n';
    expect(rows(spaced, ['Joke Master'])).toEqual(rows(spaced.replace(/\n\n/g, '\n'), ['Joke Master']));
  });
});

describe('readAgendaText: roles the timer does not time', () => {
  const FIVE = ['Toastmaster\tA', 'Chairperson\tB', 'Timer\tC', 'Table Topics Master\tD', 'Sergeant at Arms\tE'];

  it('leaves them out and says how many, when the user has no role of that name', () => {
    expect(readAgendaText([...FIVE, '2nd Sergeant at Arms\tF', 'Ah Counter\tG'].join('\n'), BUILT_INS)).toEqual({
      ok: true,
      items: [{ name: 'G', role: null, roleText: 'Ah Counter' }],
      leftOut: 6,
      unused: 0,
    });
  });

  it('puts them on the user\'s role of that name', () => {
    const roles = [...BUILT_INS, 'Toastmaster', 'timer', 'Sergeant-at-Arms'];
    expect(readAgendaText([...FIVE, '1st Speaker\tF'].join('\n'), roles)).toEqual({
      ok: true,
      items: [
        { name: 'A', role: 'Toastmaster', roleText: 'Toastmaster' },
        { name: 'C', role: 'timer', roleText: 'Timer' },
        { name: 'E', role: 'Sergeant-at-Arms', roleText: 'Sergeant at Arms' },
        { name: 'F', role: null, roleText: '1st Speaker' },
      ],
      leftOut: 2,
      unused: 0,
    });
  });

  it('knows them in any spelling of case and separators', () => {
    const text = ['SERGEANT-AT-ARMS\tA', 'Toast Master\tB', 'table topicsmaster\tC', 'TIMER\tD', '1st Speaker\tE'].join('\n');
    expect(readAgendaText(text, BUILT_INS)).toMatchObject({ items: [{ name: 'E' }], leftOut: 4 });
  });

  it('does the same in every layout', () => {
    expect(readAgendaText('Rachel (Toastmaster)\nBob (Ice Breaker)', BUILT_INS)).toEqual({
      ok: true,
      items: [{ name: 'Bob', role: 'Ice Breaker', roleText: 'Ice Breaker' }],
      leftOut: 1,
      unused: 0,
    });
    expect(readAgendaText('Timer: Sam\nBob - Ice Breaker\nKim | sergeant at arms', BUILT_INS)).toMatchObject({ items: [{ name: 'Bob' }], leftOut: 2 });
    expect(readAgendaText('Timer\nShuhao Zhang\nGrammarian\nPriya Sharma', BUILT_INS)).toEqual({
      ok: true,
      items: [{ name: 'Priya Sharma', role: null, roleText: 'Grammarian' }],
      leftOut: 1,
      unused: 0,
    });
    expect(readAgendaText('Rachel (Toastmaster)\nBob (Ice Breaker)', [...BUILT_INS, 'Toastmaster']).items.map((item) => item.role)).toEqual(['Toastmaster', 'Ice Breaker']);
  });

  it('does not take a longer role for one of them', () => {
    expect(rows('Helen (Toastmaster of the Evening)\nTom (Timer report)')).toEqual([
      ['Helen', null, 'Toastmaster of the Evening'],
      ['Tom', null, 'Timer report'],
    ]);
  });

  it('reads nobody from a text that has only such rows, and says what it left out', () => {
    expect(readAgendaText('Toastmaster\tRachel Adams\nTimer\tSam Lee', BUILT_INS)).toEqual({ ok: true, items: [], leftOut: 2, unused: 0 });
  });
});

describe('readAgendaText: a counted role and a name set apart by a spaced hyphen', () => {
  const ROLES_SEEN = ['Standard Speech', 'Ice Breaker', 'Table Topics Speech', 'Speech Evaluation', 'General Evaluation', 'Table Topics Master'];
  const LINES = ['1st Speaker - Sarah Chen', '2nd Speaker - James Wilson', '1st Evaluator - Emily Brown', 'Grammarian - Priya Sharma'];

  it('reads each line as the colon form reads it, and loses nobody', () => {
    const colon = LINES.map((line) => line.replace(' - ', ': ')).join('\n');
    expect(readAgendaText(LINES.join('\n'), ROLES_SEEN)).toEqual(readAgendaText(colon, ROLES_SEEN));
    expect(rows(LINES.join('\n'), ROLES_SEEN)).toEqual([
      ['Sarah Chen', null, '1st Speaker'],
      ['James Wilson', null, '2nd Speaker'],
      ['Emily Brown', null, '1st Evaluator'],
      ['Priya Sharma', null, 'Grammarian'],
    ]);
  });

  it('reads the name first the same way, with the number before or after the role', () => {
    expect(rows('Sarah Chen - 1st Speaker\nJames Wilson - Speaker 2')).toEqual([
      ['Sarah Chen', null, '1st Speaker'],
      ['James Wilson', null, 'Speaker 2'],
    ]);
  });

  it('still reads a counted role with a hyphen inside its own name', () => {
    expect(rows('1st Table-Topics Speaker\nPat Lee\nWord-Master 2\nSam Lee')).toEqual([
      ['Pat Lee', null, '1st Table-Topics Speaker'],
      ['Sam Lee', null, 'Word-Master 2'],
    ]);
  });
});

describe('readAgendaText: lines it takes nothing from', () => {
  it('counts a line that is no row, no name under a role and no detail of a row', () => {
    // A role heading takes one name: Bob Ray, on the next line, is not used, and the count says so.
    const text = ['Ice Breaker', 'Sarah Chen', 'Table Topics Speech', 'Ann Lee', 'Bob Ray', 'General Evaluation', 'Michael Lee'].join('\n');
    expect(readAgendaText(text, BUILT_INS)).toEqual({
      ok: true,
      items: [
        { name: 'Sarah Chen', role: 'Ice Breaker', roleText: 'Ice Breaker' },
        { name: 'Ann Lee', role: 'Table Topics Speech', roleText: 'Table Topics Speech' },
        { name: 'Michael Lee', role: 'General Evaluation', roleText: 'General Evaluation' },
      ],
      leftOut: 0,
      unused: 1,
    });
    expect(readAgendaText(['1st Speaker', 'Sarah Chen', 'My Journey', 'A talk about moving'].join('\n'), BUILT_INS).unused).toBe(2);
  });

  it('does not count the lines it knows: headers, untimed rows, role lines, a speech\'s details', () => {
    expect(readAgendaText(TABLE_DEMO, BUILT_INS).unused).toBe(0);
    expect(readAgendaText('Actual Meeting Roles\nRole\tCL\tPresenter\n1st Speaker\t\tSarah Chen', BUILT_INS).unused).toBe(0);
    expect(readAgendaText('Grammarian\nToastmaster\nRachel\n1st Speaker\nAlice\n(5:00-7:00 min)\nDeliver a speech that does a thing', BUILT_INS).unused).toBe(0);
  });

  it('counts none in a list of speakers, where every line is a row', () => {
    expect(readAgendaText(LINES_DEMO, BUILT_INS).unused).toBe(0);
    expect(readAgendaText('Bob (Ice Breaker)\n(4-6 min)\nCarol (Standard Speech)', BUILT_INS).unused).toBe(0);
  });
});

describe('readAgendaText: text it cannot tell the rows of', () => {
  it('claims nothing for a schedule with clock times', () => {
    const text = [
      '6:30 PM  Call to order, Sergeant at Arms: Mike',
      '6:35 PM  Toastmaster of the Evening: Sarah',
      'Speech 1: "My Journey" by John Smith, 5 to 7 minutes',
    ].join('\n');
    expect(readAgendaText(text, BUILT_INS)).toEqual(NOTHING);
    const bracketed = ['Riverside Speakers', '7:10 Speech 1: Amara Nwosu (4-6 min)', '7:20 Speech 2: Dmitri Volkov (5-7 min)', '7:30 Evaluation: Sofia Marchetti (2-3 min)'].join('\n');
    expect(readAgendaText(bracketed, BUILT_INS)).toEqual(NOTHING);
  });

  it('claims nothing for a schedule though its lines carry a role in brackets', () => {
    expect(readAgendaText('7:10 Ana (Ice Breaker)\n7:20 Ben (Standard Speech)\n7:30 Cy (Speech Evaluation)', BUILT_INS)).toEqual(NOTHING);
    // One line with a time in a list of bracketed lines does not make a schedule of it.
    expect(names('7:10 Ana (Ice Breaker)\nBen (Standard Speech)\nCy (Speech Evaluation)')).toEqual(['7:10 Ana', 'Ben', 'Cy']);
  });

  it('claims nothing for a table of more columns than role and name', () => {
    const text = [
      'Time\tSegment\tWho\tLength',
      '7:00\tCall to order\tSgt at Arms: Marcus Bell\t2 min',
      '7:02\tToastmaster of the Evening\tHelen Okafor\t3 min',
      '8:05\tGeneral Evaluator\tBeatrice Dubois\t3–5 min',
    ].join('\n');
    expect(readAgendaText(text, BUILT_INS)).toEqual(NOTHING);
    expect(readAgendaText(demo('e2e/zoom-client/fixtures/agenda-import/agenda.txt'), BUILT_INS)).toEqual(NOTHING);
    expect(readAgendaText('Alice\tOpening\tx\nBob\tClosing\ty', BUILT_INS)).toEqual(NOTHING);
  });

  it('does not read the rows it can place out of a table that has rows it cannot', () => {
    // Read for its two-cell rows, this would come back as Alice alone, with Priya gone and nothing said.
    expect(readAgendaText('1st Speaker\tAlice\nGrammarian\tCL2\tPriya Sharma', BUILT_INS)).toEqual(NOTHING);
    expect(readAgendaText('1st Speaker\tMichael Lee\t2 min\nStandard Speech\tSarah Chen\t2 min', BUILT_INS)).toEqual(NOTHING);
  });

  it('claims nothing for long lines of prose', () => {
    const text =
      'Hi all, here is the line-up for Tuesday: John opens with his Ice Breaker, then Sarah gives her fourth speech and Mike evaluates both of them.\nSee you there';
    expect(readAgendaText(text, BUILT_INS)).toEqual(NOTHING);
  });

  it('claims nothing for a table it cannot tell the role column of', () => {
    expect(readAgendaText('Opening\tJane Doe\nWord of the day\tRaj Patel', BUILT_INS)).toEqual(NOTHING);
    // With one of the two a role of the user's, it can.
    expect(rows('Opening\tJane Doe\nWord of the day\tRaj Patel', ['Opening'])).toEqual([
      ['Jane Doe', 'Opening', 'Opening'],
      ['Raj Patel', null, 'Word of the day'],
    ]);
  });

  it('does not read a few roles out of a page of something else', () => {
    // A Word table converted to text: one cell per line, clock times between them.
    const text = [
      'Riverside Speakers', 'Time', 'Segment', 'Who',
      '7:02', 'Toastmaster of the Evening', 'Helen Okafor',
      '7:05', 'Word of the day & Grammarian intro', 'Tomas Lindqvist',
      '7:10', 'Speech 1: "The day I moved countries" (Ice Breaker)', 'Amara Nwosu',
      '7:36', 'Table Topics Master', 'Joon-ho Park',
      '7:52', 'Evaluator for Speech 1', 'Sofia Marchetti',
      '8:03', 'Grammarian report', 'Tomas Lindqvist',
      '8:05', 'General Evaluator', 'Beatrice Dubois',
    ].join('\n');
    expect(readAgendaText(text, BUILT_INS)).toEqual(NOTHING);
    // A list of names with two role words in it is still a list of names: nobody is dropped.
    expect(names('Alice\nBob\nCarol\nGrammarian\nDan\nIce Breaker\nErin')).toEqual(['Alice', 'Bob', 'Carol', 'Grammarian', 'Dan', 'Ice Breaker', 'Erin']);
  });

  it('claims nothing for text with a line no agenda row could be, however it is shaped', () => {
    const started = Date.now();
    expect(readAgendaText(`Ana (Ice Breaker)\n${'('.repeat(2001)}`, BUILT_INS)).toEqual(NOTHING);
    expect(readAgendaText(`1st Speaker\tAlice\n2nd Speaker\t${'x'.repeat(2001)}`, BUILT_INS)).toEqual(NOTHING);
    // Not read at all, so it costs nothing.
    expect(Date.now() - started).toBeLessThan(200);
    // A long line that is still a line is read as before.
    expect(readAgendaText(`Ana (Ice Breaker)\nBen ${'b'.repeat(1900)} (Standard Speech)`, BUILT_INS).items).toHaveLength(2);
  });

  it('claims nothing for empty text', () => {
    expect(readAgendaText('', BUILT_INS)).toEqual(NOTHING);
    expect(readAgendaText('  \n \t ', BUILT_INS)).toEqual(NOTHING);
    expect(readAgendaText(undefined)).toEqual(NOTHING);
  });
});

describe('readAgendaText, strict: a file nobody has looked at', () => {
  const strict = (text, roles = BUILT_INS) => readAgendaText(text, roles, { strict: true });

  it('takes a reading only when at least half its rows got a role', () => {
    expect(strict(LINES_DEMO).items).toHaveLength(9);
    expect(strict('Ana (Ice Breaker)\nBen (Standard Speech)\nCy (Keynote)').items).toHaveLength(3);
    // Brackets that name none of the user's roles could be anything.
    expect(strict('Ana (Opening)\nBen (Closing)\nCy (Standard Speech)')).toEqual(NOTHING);
    // A role table whose roles are the user's own is as sure as a list.
    expect(strict(TABLE_DEMO, ['1st Speaker', '2nd Speaker', '3rd Speaker', 'Grammarian', 'General Evaluator']).items).toHaveLength(9);
    expect(strict('Bob - Ice Breaker\nCarol - Standard Speech').items).toHaveLength(2);
  });

  it('leaves a table of roles the user does not have to the model', () => {
    // By names alone none of these rows gets a role; the model can say which role each one is.
    expect(strict(TABLE_DEMO)).toEqual(NOTHING);
    expect(strict('Actual Meeting Roles\nRole\tCL\tPresenter\n1st Speaker\t\tSarah Chen\nGrammarian\t\tPriya Sharma')).toEqual(NOTHING);
    expect(strict('Role\tName\nToastmaster\tAlice\nSpeaker 1\tBob\nGeneral Evaluator\tFrank\nGrammarian\tGrace')).toEqual(NOTHING);
    expect(strict('Timer\nShuhao Zhang\nGrammarian\nPriya Sharma')).toEqual(NOTHING);
  });

  it('never takes a list of names or anything with a clock time in it', () => {
    expect(strict('Alice\nBob\nCarol')).toEqual(NOTHING);
    // One clock time is enough to doubt it.
    expect(strict('7:10 Ana (Ice Breaker)\nBen (Standard Speech)\nCy (Standard Speech)')).toEqual(NOTHING);
    expect(strict('7:10 Speech 1: Amara Nwosu (4-6 min)\n7:20 Speech 2: Dmitri Volkov (5-7 min)')).toEqual(NOTHING);
  });
});

describe('readAgendaText: what it costs on the worst text it accepts', () => {
  // Each of these took seconds in the parsers this reader replaced, before
  // their patterns were made one pass. The budget is generous on purpose: it
  // fails on a pattern that backtracks, not on a slow machine.
  const within = (ms, run) => {
    const started = performance.now();
    run();
    expect(performance.now() - started).toBeLessThan(ms);
  };
  const longLines = (line) => Array.from({ length: 9 }, () => line).join('\n');

  it('reads brackets and hashes without backtracking through them', () => {
    const text = `Actual Meeting Roles\n1st Speaker\tA\n${longLines('('.repeat(999) + '#1'.repeat(499))}`;
    within(400, () => readAgendaText(text, BUILT_INS, { strict: true }));
    within(400, () => readAgendaText(text, BUILT_INS));
  });

  it('splits long runs of spaces, tabs and separators in one pass', () => {
    within(400, () => readAgendaText(`${'\t'.repeat(19_999)}x`, BUILT_INS));
    within(400, () => readAgendaText(longLines(`${' '.repeat(1998)}x`), BUILT_INS));
    within(400, () => readAgendaText(longLines(`timer${' '.repeat(1990)}x`), BUILT_INS));
    within(400, () => readAgendaText(longLines('a - '.repeat(499)), BUILT_INS));
    within(400, () => readAgendaText(longLines('a,'.repeat(999)), BUILT_INS));
    within(400, () => readAgendaText(longLines('a '.repeat(999)), BUILT_INS));
  });

  it('stays bounded on unclosed brackets', () => {
    within(400, () => readAgendaText(longLines(`A (x)\n${'('.repeat(1999)}`), BUILT_INS));
    within(400, () => readAgendaText(longLines(`A (x)\n${'(a)'.repeat(660)}`), BUILT_INS));
  });

  it("looks a line up in the user's roles without going through the list for each line", () => {
    // Sixty roles of the user's own, and a table in the shortest lines it can
    // have, ten times as long as the Worker lets a file's text be.
    const roles = Array.from({ length: 60 }, (_, i) => `Custom Role Number ${i} With Several Words`);
    const header = 'Actual Meeting Roles\n1st Speaker\tA\n';
    const oneWord = header + Array.from({ length: 66_000 }, () => 'ab').join('\n');
    const twoCells = header + Array.from({ length: 39_900 }, () => 'x\ty').join('\n');
    within(400, () => readAgendaText(oneWord, roles, { strict: true }));
    within(400, () => readAgendaText(twoCells, roles, { strict: true }));
  });
});

describe('readAgendaLines: every line as a speaker', () => {
  const lines = (text, roles = BUILT_INS) => readAgendaLines(text, roles).map((item) => [item.name, item.role, item.roleText]);

  it('makes one row of each line that is not blank, whatever the text is', () => {
    const schedule = '6:30 PM  Call to order\n\n6:40 PM  Speech 1: "My Journey" by John Smith';
    expect(lines(schedule)).toEqual([
      ['6:30 PM  Call to order', null, ''],
      ['6:40 PM  Speech 1: "My Journey" by John Smith', null, ''],
    ]);
  });

  it('gives a line the role it names, as a reading would', () => {
    expect(lines('Bob (Ice Breaker)\nCarol - Standard Speech\nDan (Keynote)\nErin\n(Ice Breaker)')).toEqual([
      ['Bob', 'Ice Breaker', 'Ice Breaker'],
      ['Carol', 'Standard Speech', 'Standard Speech'],
      ['Dan', null, 'Keynote'],
      ['Erin', null, ''],
      ['Speaker 5', 'Ice Breaker', 'Ice Breaker'],
    ]);
  });

  it('leaves no line out, not even a role the timer does not time', () => {
    expect(lines('Rachel (Toastmaster)\nTimer: Sam\n(4-6 min)')).toEqual([
      ['Rachel', null, 'Toastmaster'],
      ['Sam', null, 'Timer'],
      ['(4-6 min)', null, ''],
    ]);
  });

  it('keeps a table row of three cells or more whole', () => {
    expect(lines('Grammarian\tCL2\tPriya Sharma')).toEqual([['Grammarian\tCL2\tPriya Sharma', null, '']]);
  });

  it('returns an empty list for blank text', () => {
    expect(readAgendaLines('')).toEqual([]);
    expect(readAgendaLines('  \n \n')).toEqual([]);
    expect(readAgendaLines(undefined)).toEqual([]);
  });
});

describe('hasProjectRef', () => {
  // The pattern it replaced. Kept here as the definition of what it must answer.
  const pattern = /\(.*#\d+.*\)/;

  it('finds a project reference in brackets, and nothing else', () => {
    expect(hasProjectRef('Icebreaker (#1 Pathways: Ice Breaker, Dynamic Leadership)')).toBe(true);
    expect(hasProjectRef('Speaking is Fun (Level 2, #12)')).toBe(true);
    expect(hasProjectRef('(4:00-6:00 min)')).toBe(false);
    expect(hasProjectRef('Sarah Chen')).toBe(false);
    expect(hasProjectRef('#1 (Pathways)')).toBe(false);
    expect(hasProjectRef('(#1')).toBe(false);
    expect(hasProjectRef('(# 1)')).toBe(false);
    expect(hasProjectRef('')).toBe(false);
  });

  it('answers as the old pattern did on 20,000 strings of the characters that matter', () => {
    const alphabet = ['(', ')', '#', '1', '7', 'a', ' ', '-', ':'];
    let seed = 42;
    const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const differing = [];
    for (let i = 0; i < 20_000; i += 1) {
      let text = '';
      const length = Math.floor(next() * 14);
      for (let j = 0; j < length; j += 1) text += alphabet[Math.floor(next() * alphabet.length)];
      if (pattern.test(text) !== hasProjectRef(text)) differing.push(text);
    }
    expect(differing).toEqual([]);
  });

  it('takes one pass over a line the old pattern took 200 ms on', () => {
    const line = '('.repeat(1000) + '#1'.repeat(499);
    const started = performance.now();
    expect(hasProjectRef(line)).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
  });
});
