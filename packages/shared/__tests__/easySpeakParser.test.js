import { readFileSync } from 'node:fs';
import path from 'node:path';
import { hasProjectRef, isEasySpeakFormat, parseEasySpeakText } from '../easySpeakParser.js';
import { BREAK_ROLE, ROLE_OPTIONS } from '../timingRules.js';

// The sample agenda at the repo root, the one the demo and the e2e suite paste.
const EASYSPEAK_DEMO = readFileSync(path.resolve(__dirname, '../../..', 'demo-agenda-easyspeak.txt'), 'utf8');

describe('isEasySpeakFormat', () => {
  it('returns true for text containing "Actual Meeting Roles"', () => {
    expect(isEasySpeakFormat('Actual Meeting Roles\n1st Speaker\tAlice')).toBe(true);
  });

  it('returns true for text containing the tab-separated header "Role\\tCL\\tPresenter"', () => {
    expect(isEasySpeakFormat('Role\tCL\tPresenter\n1st Speaker\tAlice')).toBe(true);
  });

  it('returns true when text starts with an ordinal speaker pattern (1st Speaker ...)', () => {
    expect(isEasySpeakFormat('1st Speaker Alice')).toBe(true);
  });

  it('returns true for "General Evaluator John"', () => {
    expect(isEasySpeakFormat('General Evaluator John')).toBe(true);
  });

  it('returns true for "Table Topics Master John"', () => {
    expect(isEasySpeakFormat('Table Topics Master John')).toBe(true);
  });

  it('returns false for plain text "Hello world"', () => {
    expect(isEasySpeakFormat('Hello world')).toBe(false);
  });

  it('returns false for an empty string', () => {
    expect(isEasySpeakFormat('')).toBe(false);
  });
});

describe('parseEasySpeakText', () => {
  describe('tab-separated format', () => {
    it('parses "1st Speaker\\tAlice\\n2nd Speaker\\tBob" into two Standard Speech entries', () => {
      const text = '1st Speaker\tAlice\n2nd Speaker\tBob';
      const result = parseEasySpeakText(text);
      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({ name: 'Alice', role: 'Standard Speech' });
      expect(result[1]).toMatchObject({ name: 'Bob', role: 'Standard Speech' });
    });

    it('parses "General Evaluator\\tCarol" into a General Evaluation entry', () => {
      const text = 'General Evaluator\tCarol';
      const result = parseEasySpeakText(text);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ name: 'Carol', role: 'General Evaluation' });
    });

    it('parses "1st Evaluator\\tBob" into a Speech Evaluation entry', () => {
      const text = '1st Evaluator\tBob';
      const result = parseEasySpeakText(text);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ name: 'Bob', role: 'Speech Evaluation' });
    });
  });

  describe('multi-line format (role on one line, name on next)', () => {
    it('parses alternating role/name lines', () => {
      const text = '1st Speaker\nAlice\n1st Evaluator\nBob';
      const result = parseEasySpeakText(text);
      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({ name: 'Alice', role: 'Standard Speech' });
      expect(result[1]).toMatchObject({ name: 'Bob', role: 'Speech Evaluation' });
    });
  });

  describe('excluded roles are filtered out', () => {
    it('excludes Chairperson, Timer, Toastmaster, and Sergeant at Arms but keeps 1st Speaker', () => {
      const text = [
        'Chairperson\tJohn',
        '1st Speaker\tAlice',
        'Timer\tBob',
        'Sergeant at Arms\tCarol',
      ].join('\n');
      const result = parseEasySpeakText(text);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ name: 'Alice', role: 'Standard Speech' });
    });

    it('excludes Table Topics Master', () => {
      const text = 'Table Topics Master\tDave\n1st Speaker\tAlice';
      const result = parseEasySpeakText(text);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ name: 'Alice', role: 'Standard Speech' });
    });
  });

  describe('empty and whitespace input', () => {
    it('returns an empty array for an empty string', () => {
      expect(parseEasySpeakText('')).toEqual([]);
    });

    it('returns an empty array for whitespace-only input', () => {
      expect(parseEasySpeakText('   \n  \n  ')).toEqual([]);
    });
  });

  describe('Ice Breaker detection via speech details', () => {
    it('maps a speaker to Ice Breaker when speech details contain "Icebreaker"', () => {
      // Use pathways keyword to trigger showSpeechDetailsMode, then put
      // the speaker name followed by an Icebreaker speech title.
      const text = [
        '1st Speaker\tAlice',
        'Icebreaker - The Ice Breaker (pathways)',
      ].join('\n');
      const result = parseEasySpeakText(text);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ name: 'Alice', role: 'Ice Breaker' });
    });

    it('maps a speaker to Ice Breaker when speech details contain "ice breaker"', () => {
      const text = [
        '1st Speaker\tAlice',
        'The ice breaker speech (pathways)',
      ].join('\n');
      const result = parseEasySpeakText(text);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ name: 'Alice', role: 'Ice Breaker' });
    });
  });

  describe('result item shape', () => {
    it('each item has name, role, originalShortRole, and speechDetails properties', () => {
      const text = '1st Speaker\tAlice';
      const result = parseEasySpeakText(text);
      expect(result).toHaveLength(1);
      expect(result[0]).toHaveProperty('name');
      expect(result[0]).toHaveProperty('role');
      expect(result[0]).toHaveProperty('originalShortRole');
      expect(result[0]).toHaveProperty('speechDetails');
    });
  });
});

describe('parseEasySpeakText: every timed row is read', () => {
  const read = (text) => parseEasySpeakText(text).map((row) => [row.name, row.role, row.originalShortRole]);
  // A speech title with a project reference puts the parser in "show speech details" mode.
  const SPEAKER_WITH_DETAILS = ['1st Speaker\tSarah Chen', 'Icebreaker (#1 Pathways: Ice Breaker, Dynamic Leadership)', '(4:00-6:00 min)', ''];

  it('reads the nine timed rows of the demo agenda, in the order of the agenda', () => {
    expect(read(EASYSPEAK_DEMO)).toEqual([
      ['Priya Sharma', 'Short Roles', 'Grammarian'],
      ['Sarah Chen', 'Ice Breaker', null],
      ['James Wilson', 'Standard Speech', null],
      ['Maria Garcia', 'Standard Speech', null],
      ['Emily Brown', 'Speech Evaluation', null],
      ['Alex Thompson', 'Speech Evaluation', null],
      ['Natalie Foster', 'Speech Evaluation', null],
      ['Michael Lee', 'General Evaluation', null],
      ['Jordan Blake', 'Short Roles', 'Ah Counter'],
    ]);
  });

  it('keeps the rows it reads from that agenda free of their neighbours', () => {
    const rows = parseEasySpeakText(EASYSPEAK_DEMO);
    const details = Object.fromEntries(rows.map((row) => [row.name, row.speechDetails]));
    // The General Evaluator's row used to end up here, and the Sergeant at Arms' would have next.
    expect(details['Natalie Foster']).toBeNull();
    expect(details['Jordan Blake']).toBeNull();
    // A speaker's own details are still collected.
    expect(details['Sarah Chen']).toBe('Icebreaker (#1 Pathways: Ice Breaker, Dynamic Leadership) (4:00-6:00 min)');
  });

  describe('a role row right after another role row, with speech details shown', () => {
    it('is read as a row, tab-separated', () => {
      const text = [...SPEAKER_WITH_DETAILS, '3rd Evaluator\tNatalie Foster', 'General Evaluator\tMichael Lee'].join('\n');
      expect(read(text)).toEqual([
        ['Sarah Chen', 'Ice Breaker', null],
        ['Natalie Foster', 'Speech Evaluation', null],
        ['Michael Lee', 'General Evaluation', null],
      ]);
      expect(parseEasySpeakText(text)[1].speechDetails).toBeNull();
    });

    it('is read as a row, separated by spaces', () => {
      const text = [...SPEAKER_WITH_DETAILS, '3rd Evaluator    Natalie Foster', 'General Evaluator    Michael Lee'].join('\n');
      expect(read(text).slice(1)).toEqual([
        ['Natalie Foster', 'Speech Evaluation', null],
        ['Michael Lee', 'General Evaluation', null],
      ]);
    });

    it('is not kept as the details of the row above when the timer skips its role', () => {
      const text = [...SPEAKER_WITH_DETAILS, 'Grammarian\tPriya Sharma', 'Table Topics Master\tDaniel Park'].join('\n');
      const rows = parseEasySpeakText(text);
      expect(rows.map((row) => row.name)).toEqual(['Sarah Chen', 'Priya Sharma']);
      expect(rows[1].speechDetails).toBeNull();
    });

    it('still takes a long speech title as the details of the speaker above it', () => {
      const text = ['2nd Speaker\tJames Wilson', 'Speaking is Fun (#2 Pathways: Evaluation and Feedback, Effective Coaching)'].join('\n');
      expect(parseEasySpeakText(text)).toMatchObject([
        { name: 'James Wilson', speechDetails: 'Speaking is Fun (#2 Pathways: Evaluation and Feedback, Effective Coaching)' },
      ]);
    });
  });

  describe('a role with nobody in it yet', () => {
    it('does not take the next role row as its name', () => {
      // "Ah Counter" with an empty name cell, then the General Evaluator's row.
      const text = ['1st Speaker\tSarah Chen', 'Ah Counter\t', 'General Evaluator\tMichael Lee'].join('\n');
      expect(read(text)).toEqual([
        ['Sarah Chen', 'Standard Speech', null],
        ['Michael Lee', 'General Evaluation', null],
      ]);
    });

    it('does not take a row the timer skips as its name either', () => {
      const text = ['Grammarian\t', 'Sergeant at Arms\tChris Nguyen', '1st Speaker\tSarah Chen'].join('\n');
      expect(read(text)).toEqual([['Sarah Chen', 'Standard Speech', null]]);
    });

    describe('with the role on one line and the name on the next', () => {
      it('does not take the role line below it as its name', () => {
        // The Grammarian's name used to come back as "General Evaluator", and Michael Lee was lost.
        expect(read('Grammarian\nGeneral Evaluator\nMichael Lee')).toEqual([['Michael Lee', 'General Evaluation', null]]);
      });

      it.each([
        ['General Evaluator', [['Pat Lee', 'General Evaluation', null]]],
        ['Grammarian', [['Pat Lee', 'Short Roles', 'Grammarian']]],
        ['grammarian', [['Pat Lee', 'Short Roles', 'Grammarian']]],
        ['Toast', [['Pat Lee', 'Short Roles', 'Toast']]],
        ['Moment of Humour', [['Pat Lee', 'Short Roles', 'Moment Of Humour']]],
        ['Moment of Humor', [['Pat Lee', 'Short Roles', 'Moment Of Humor']]],
        ['Moment of Reflection', [['Pat Lee', 'Short Roles', 'Moment Of Reflection']]],
        ['Ah Counter', [['Pat Lee', 'Short Roles', 'Ah Counter']]],
        ['Ah-Counter', [['Pat Lee', 'Short Roles', 'Ah-Counter']]],
        ['Public Speaking Tip', [['Pat Lee', 'Short Roles', 'Public Speaking Tip']]],
        // A role the timer skips is a role line too. The speaker above it has nobody, and Pat Lee,
        // who has the skipped role, stays out as before.
        ['Toastmaster', []],
        ['Chairperson', []],
        ['Timer', []],
        ['Table Topics Master', []],
        ['Sergeant at Arms', []],
        // With a number in front. These two already read right: a line that starts with one was never a name.
        ['2nd Grammarian', [['Pat Lee', 'Short Roles', 'Grammarian']]],
        ['2nd Sergeant at Arms', []],
      ])('reads "%s" on the line below it as a role, not as its name', (wording, rows) => {
        expect(read(`1st Speaker\n${wording}\nPat Lee`)).toEqual(rows);
      });

      it('reads past several roles in a row with nobody in them', () => {
        expect(read('Grammarian\nAh Counter\nGeneral Evaluator\nMichael Lee')).toEqual([['Michael Lee', 'General Evaluation', null]]);
        // The same from EasySpeak's table: an empty name cell leaves the role alone on its line.
        expect(read('Grammarian\t\nAh Counter\t\nGeneral Evaluator\tMichael Lee')).toEqual([['Michael Lee', 'General Evaluation', null]]);
      });

      it('still reads the rows around it', () => {
        expect(read('1st Speaker\nAlice\nGrammarian\nGeneral Evaluator\nMichael Lee\n1st Evaluator\nBob')).toEqual([
          ['Alice', 'Standard Speech', null],
          ['Michael Lee', 'General Evaluation', null],
          ['Bob', 'Speech Evaluation', null],
        ]);
      });

      // The whole line has to be the role. A word of one in a name, first or last, is a person.
      it.each(['Tim Timer', 'John Timerman', 'Timerman, John', 'Sarah Counter', 'Grace Toast', 'Arthur Sergeant'])(
        'still takes "%s" as the name of the role above it',
        (name) => {
          expect(read(`1st Speaker\n${name}`)).toEqual([[name, 'Standard Speech', null]]);
          expect(read(`Grammarian\n${name}\n1st Evaluator\nBob`)).toEqual([
            [name, 'Short Roles', 'Grammarian'],
            ['Bob', 'Speech Evaluation', null],
          ]);
        }
      );
    });
  });

  describe('short roles it knows but did not read', () => {
    it.each([
      ['Ah Counter', 'Ah Counter'],
      ['Ah-Counter', 'Ah-Counter'],
      ['ah counter', 'Ah Counter'],
      ['Public Speaking Tip', 'Public Speaking Tip'],
    ])('reads a "%s" row, tab-separated', (written, shortRole) => {
      expect(read(`${written}\tJordan Blake`)).toEqual([['Jordan Blake', 'Short Roles', shortRole]]);
    });

    it.each([
      ['Ah Counter', 'Ah Counter'],
      ['Ah-Counter', 'Ah-Counter'],
      ['Public Speaking Tip', 'Public Speaking Tip'],
    ])('reads a "%s" row with the role on one line and the name on the next', (written, shortRole) => {
      expect(read(`${written}\nJordan Blake`)).toEqual([['Jordan Blake', 'Short Roles', shortRole]]);
    });

    it('reads an "Ah Counter" row separated by spaces, and one among other rows', () => {
      expect(read('Ah Counter    Jordan Blake')).toEqual([['Jordan Blake', 'Short Roles', 'Ah Counter']]);
      expect(read('1st Speaker\nAlice\nAh Counter\nJordan Blake\n1st Evaluator\nBob')).toEqual([
        ['Alice', 'Standard Speech', null],
        ['Jordan Blake', 'Short Roles', 'Ah Counter'],
        ['Bob', 'Speech Evaluation', null],
      ]);
    });
  });

  describe('"Moment of Humor", in either spelling', () => {
    // The American spelling was not read at all. Each row keeps the spelling of its agenda.
    const SPELLINGS = [
      ['Moment of Humor', 'Moment Of Humor'],
      ['Moment of Humour', 'Moment Of Humour'],
    ];

    it.each(SPELLINGS)('reads a "%s" row, tab-separated', (written, shortRole) => {
      expect(read(`${written}\tDana Reyes`)).toEqual([['Dana Reyes', 'Short Roles', shortRole]]);
    });

    it.each(SPELLINGS)('reads a "%s" row separated by spaces', (written, shortRole) => {
      expect(read(`${written}    Dana Reyes`)).toEqual([['Dana Reyes', 'Short Roles', shortRole]]);
    });

    it.each(SPELLINGS)('reads a "%s" row with the role on one line and the name on the next', (written, shortRole) => {
      expect(read(`${written}\nDana Reyes`)).toEqual([['Dana Reyes', 'Short Roles', shortRole]]);
    });

    it('reads it among other rows, whatever the case', () => {
      expect(read('1st Speaker\tAlice\nMOMENT OF HUMOR\tDana Reyes\n1st Evaluator\tBob')).toEqual([
        ['Alice', 'Standard Speech', null],
        ['Dana Reyes', 'Short Roles', 'Moment Of Humor'],
        ['Bob', 'Speech Evaluation', null],
      ]);
      expect(read('1st Speaker\nAlice\nmoment of humor\nDana Reyes\n1st Evaluator\nBob')).toEqual([
        ['Alice', 'Standard Speech', null],
        ['Dana Reyes', 'Short Roles', 'Moment Of Humor'],
        ['Bob', 'Speech Evaluation', null],
      ]);
    });

    it('does not take a speech title with "humorous" and "moment" in it for the role', () => {
      // "humorous" is spelled one way everywhere, and "humour" was never found in it. Taken for a
      // role, the title would end the speaker's row before its details say it is an Ice Breaker.
      const text = ['1st Speaker', 'Sarah Chen', 'My Most Humorous Moment', '(#1 Pathways: Ice Breaker, Dynamic Leadership)', '', '1st Evaluator', 'Emily Brown'].join('\n');
      expect(read(text)).toEqual([
        ['Sarah Chen', 'Ice Breaker', null],
        ['Emily Brown', 'Speech Evaluation', null],
      ]);
    });
  });

  it('still leaves out the roles the timer does not time', () => {
    const text = ['Toastmaster\tA', 'Chairperson\tB', 'Timer\tC', 'Table Topics Master\tD', 'Sergeant at Arms\tE', '2nd Sergeant at Arms\tF', 'Ah Counter\tG'].join('\n');
    expect(read(text)).toEqual([['G', 'Short Roles', 'Ah Counter']]);
  });
});

describe('parseEasySpeakText: the role a row gets from the roles the user can pick', () => {
  const BUILT_INS = ROLE_OPTIONS;
  // A club that removed every built-in role and made its own.
  const OWN_ONLY = ['Speech 5-7', 'Evaluation', 'General Evaluator', 'Grammarian', 'ah-counter', '1min Role', BREAK_ROLE];
  const read = (text, roles) => parseEasySpeakText(text, roles).map((row) => [row.name, row.role, row.roleText, row.originalShortRole]);

  it('gives each row the built-in it maps to while the user has it, and keeps how the agenda worded the role', () => {
    expect(read(EASYSPEAK_DEMO, BUILT_INS)).toEqual([
      ['Priya Sharma', 'Short Roles', 'Grammarian', 'Grammarian'],
      ['Sarah Chen', 'Ice Breaker', '1st Speaker', null],
      ['James Wilson', 'Standard Speech', '2nd Speaker', null],
      ['Maria Garcia', 'Standard Speech', '3rd Speaker', null],
      ['Emily Brown', 'Speech Evaluation', '1st Evaluator', null],
      ['Alex Thompson', 'Speech Evaluation', '2nd Evaluator', null],
      ['Natalie Foster', 'Speech Evaluation', '3rd Evaluator', null],
      ['Michael Lee', 'General Evaluation', 'General Evaluator', null],
      ['Jordan Blake', 'Short Roles', 'Ah Counter', 'Ah Counter'],
    ]);
  });

  it('reads as on a device with the built-in roles when it is given no list', () => {
    expect(parseEasySpeakText(EASYSPEAK_DEMO)).toEqual(parseEasySpeakText(EASYSPEAK_DEMO, BUILT_INS));
  });

  it("puts a row on the user's own role when it has the agenda's exact name, ahead of the built-in", () => {
    const roles = [...BUILT_INS, 'Grammarian', 'General Evaluator'];
    const rows = read(EASYSPEAK_DEMO, roles);
    // Not "Short Roles - Grammarian": the club made a Grammarian role to time the Grammarian.
    expect(rows[0]).toEqual(['Priya Sharma', 'Grammarian', 'Grammarian', null]);
    expect(rows[7]).toEqual(['Michael Lee', 'General Evaluator', 'General Evaluator', null]);
    // No role of theirs is called "Ah Counter" or "1st Speaker": the built-ins, as before.
    expect(rows[8]).toEqual(['Jordan Blake', 'Short Roles', 'Ah Counter', 'Ah Counter']);
    expect(rows[1]).toEqual(['Sarah Chen', 'Ice Breaker', '1st Speaker', null]);
  });

  it('takes the same words as the same name, whatever the case or punctuation', () => {
    expect(read('Ah Counter\tJordan Blake', ['ah-counter'])).toEqual([['Jordan Blake', 'ah-counter', 'Ah Counter', null]]);
    expect(read('GENERAL EVALUATOR\nMichael Lee', ['General Evaluator'])).toEqual([
      ['Michael Lee', 'General Evaluator', 'GENERAL EVALUATOR', null],
    ]);
  });

  it('takes nothing looser than the same words: "1st Speaker" is not a role called "Speaker"', () => {
    const roles = ['Speaker', 'Speech', 'Evaluator', 'Evaluation', 'General Evaluation Report', 'Counter'];
    expect(read('1st Speaker\tSarah Chen\n1st Evaluator\tEmily Brown\nGeneral Evaluator\tMichael Lee\nAh Counter\tJordan Blake', roles)).toEqual([
      ['Sarah Chen', null, '1st Speaker', null],
      ['Emily Brown', null, '1st Evaluator', null],
      ['Michael Lee', null, 'General Evaluator', null],
      ['Jordan Blake', null, 'Ah Counter', null],
    ]);
    // The number is part of the wording: only a role called "1st Speaker" is that.
    expect(read('1st Speaker\tSarah Chen', ['1st Speaker'])).toEqual([['Sarah Chen', '1st Speaker', '1st Speaker', null]]);
  });

  it('leaves a row with no role when the user has neither, and never guesses one', () => {
    expect(read(EASYSPEAK_DEMO, OWN_ONLY)).toEqual([
      ['Priya Sharma', 'Grammarian', 'Grammarian', null],
      ['Sarah Chen', null, '1st Speaker - Ice Breaker', null],
      ['James Wilson', null, '2nd Speaker', null],
      ['Maria Garcia', null, '3rd Speaker', null],
      ['Emily Brown', null, '1st Evaluator', null],
      ['Alex Thompson', null, '2nd Evaluator', null],
      ['Natalie Foster', null, '3rd Evaluator', null],
      ['Michael Lee', 'General Evaluator', 'General Evaluator', null],
      ['Jordan Blake', 'ah-counter', 'Ah Counter', null],
    ]);
  });

  it('gives no row a role when there is no role to give', () => {
    expect(read('1st Speaker\tAlice\nGrammarian\tBob', [])).toEqual([
      ['Alice', null, '1st Speaker', null],
      ['Bob', null, 'Grammarian', null],
    ]);
    expect(read('1st Speaker\tAlice', null)).toEqual([['Alice', null, '1st Speaker', null]]);
  });

  it('does not put an Ice Breaker on Standard Speech when only that one is left', () => {
    const text = '1st Speaker\tSarah Chen\nIcebreaker (#1 Pathways: Ice Breaker, Dynamic Leadership)';
    const withoutIceBreaker = BUILT_INS.filter((role) => role !== 'Ice Breaker');
    // Timed as a 5 to 7 minute speech it would be the wrong colours; the row says what it is instead.
    expect(read(text, withoutIceBreaker)).toEqual([['Sarah Chen', null, '1st Speaker - Ice Breaker', null]]);
    expect(read(text, BUILT_INS)).toEqual([['Sarah Chen', 'Ice Breaker', '1st Speaker', null]]);
  });

  describe('a role the parser has no word for', () => {
    const AGENDA = ['1st Speaker\tSarah Chen', 'Joke Master\tSam Lee', 'Word of the Day\tLee Wong', '1st Evaluator\tEmily Brown'].join('\n');

    it('is read when one of the roles the user added has exactly that name', () => {
      expect(read(AGENDA, [...BUILT_INS, 'Joke Master'])).toEqual([
        ['Sarah Chen', 'Standard Speech', '1st Speaker', null],
        ['Sam Lee', 'Joke Master', 'Joke Master', null],
        ['Emily Brown', 'Speech Evaluation', '1st Evaluator', null],
      ]);
      expect(read(AGENDA, [...BUILT_INS, 'joke-master', 'Word of the day']).map((row) => row[1])).toEqual([
        'Standard Speech',
        'joke-master',
        'Word of the day',
        'Speech Evaluation',
      ]);
    });

    it('stays out when no role of the user has that name, as before', () => {
      expect(read(AGENDA, BUILT_INS).map((row) => row[0])).toEqual(['Sarah Chen', 'Emily Brown']);
      expect(read(AGENDA, [...BUILT_INS, 'Joke', 'Master of Jokes']).map((row) => row[0])).toEqual(['Sarah Chen', 'Emily Brown']);
    });

    it('is read with the role on one line and the name on the next, and separated by spaces', () => {
      expect(read('1st Speaker\nSarah Chen\nJoke Master\nSam Lee\n1st Evaluator\nEmily Brown', ['Joke Master'])).toEqual([
        ['Sarah Chen', null, '1st Speaker', null],
        ['Sam Lee', 'Joke Master', 'Joke Master', null],
        ['Emily Brown', null, '1st Evaluator', null],
      ]);
      expect(read('Joke Master    Sam Lee', ['Joke Master'])).toEqual([['Sam Lee', 'Joke Master', 'Joke Master', null]]);
    });

    it('is not taken as the speech details of the row above it', () => {
      const text = ['1st Speaker\tSarah Chen', 'Icebreaker (#1 Pathways: Ice Breaker)', '', 'Grammarian\tPriya Sharma', 'Word of the Day\tLee Wong'].join('\n');
      const rows = parseEasySpeakText(text, [...BUILT_INS, 'Word of the Day']);
      expect(rows.map((row) => [row.name, row.role, row.speechDetails])).toEqual([
        ['Sarah Chen', 'Ice Breaker', 'Icebreaker (#1 Pathways: Ice Breaker)'],
        ['Priya Sharma', 'Short Roles', null],
        ['Lee Wong', 'Word of the Day', null],
      ]);
    });

    it('is not read from a line that only happens to be one of the app\'s built-in role names', () => {
      // A speech called "Ice Breaker", and its project on the same table row.
      const text = ['1st Speaker\tSarah Chen', 'Ice Breaker\tLevel 1 Project 1', '2nd Speaker\tJames Wilson', 'Custom\tSomething Else'].join('\n');
      expect(read(text, BUILT_INS).map((row) => row[0])).toEqual(['Sarah Chen', 'James Wilson']);
    });

    it('is not read from a role name on a line of its own with no name under it', () => {
      // "Opening" is one of the user's roles, and also the title of the first speech.
      const text = ['1st Speaker', 'Sarah Chen', 'Opening', '(#1 Pathways: Ice Breaker, Dynamic Leadership)', '', '1st Evaluator', 'Emily Brown'].join('\n');
      expect(read(text, [...BUILT_INS, 'Opening']).map((row) => [row[0], row[1]])).toEqual([
        ['Sarah Chen', 'Ice Breaker'],
        ['Emily Brown', 'Speech Evaluation'],
      ]);
    });

    describe('beside a role with nobody in it yet, with the role on one line and the name on the next', () => {
      const ROLES = [...BUILT_INS, 'Joke Master', 'Word of the Day'];

      it('is not taken as the name of the role above it', () => {
        expect(read('Grammarian\nJoke Master\nSam Lee', ROLES)).toEqual([['Sam Lee', 'Joke Master', 'Joke Master', null]]);
        // The same words are the same role, as everywhere else.
        expect(read('1st Speaker\nJOKE-MASTER\nSam Lee', ROLES)).toEqual([['Sam Lee', 'Joke Master', 'JOKE-MASTER', null]]);
      });

      it('does not take the role line below it as its name', () => {
        expect(read('Joke Master\nGrammarian\nPriya Sharma', ROLES)).toEqual([['Priya Sharma', 'Short Roles', 'Grammarian', 'Grammarian']]);
        expect(read('Joke Master\nWord of the Day\nLee Wong', ROLES)).toEqual([['Lee Wong', 'Word of the Day', 'Word of the Day', null]]);
      });

      it('is not taken as a name when it has nobody in it either', () => {
        const alice = [['Alice', 'Standard Speech', '1st Speaker', null]];
        expect(read('Grammarian\nJoke Master\n1st Speaker\nAlice', ROLES)).toEqual(alice);
        expect(read('Grammarian\nJoke Master\nWord of the Day\n1st Speaker\nAlice', ROLES)).toEqual(alice);
        // The same from EasySpeak's table: an empty name cell leaves the role alone on its line.
        expect(read('Grammarian\t\nJoke Master\t\n1st Speaker\tAlice', ROLES)).toEqual(alice);
      });

      it('puts nobody on the role above it by a guess', () => {
        // One of the user's roles is read only with a name right under it. After the blank line,
        // Sam Lee could be the Joke Master: the Grammarian, with a role line under it, has nobody.
        expect(read('Grammarian\nJoke Master\n\nSam Lee', ROLES)).toEqual([]);
      });

      it("still takes a name that only has a word of one of the user's roles in it", () => {
        const roles = [...BUILT_INS, 'Counter', 'Master', 'Joke Master'];
        expect(read('1st Speaker\nSarah Counter', roles)).toEqual([['Sarah Counter', 'Standard Speech', '1st Speaker', null]]);
        expect(read('Joke Master\nJoe Master', roles)).toEqual([['Joe Master', 'Joke Master', 'Joke Master', null]]);
      });
    });
  });

  it('keeps "Moment of Humor" as the agenda spelled it, on the built-in role or with no role', () => {
    expect(read('Moment of Humor\tDana Reyes', BUILT_INS)).toEqual([['Dana Reyes', 'Short Roles', 'Moment of Humor', 'Moment Of Humor']]);
    // A device with no Short Roles and no role of that name: the row is read, and asks for a role.
    expect(read('Moment of Humor\nDana Reyes', OWN_ONLY)).toEqual([['Dana Reyes', null, 'Moment of Humor', null]]);
  });

  it("still leaves out the roles the timer skips, even when the user has a role of that name", () => {
    const roles = [...BUILT_INS, 'Toastmaster', 'Timer', 'Table Topics Master', 'Chairperson', 'Sergeant at Arms'];
    const text = ['Toastmaster\tA', 'Chairperson\tB', 'Timer\tC', 'Table Topics Master\tD', 'Sergeant at Arms\tE', '1st Speaker\tF'].join('\n');
    expect(read(text, roles)).toEqual([['F', 'Standard Speech', '1st Speaker', null]]);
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
