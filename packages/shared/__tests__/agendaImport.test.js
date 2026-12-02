import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  matchAgendaFormat,
  requestAgendaRead,
  normalizeAgendaItems,
  agendaFileType,
  agendaFileProblem,
  agendaReadMessage,
  prepareAgendaImages,
  agendaImageBands,
  readAgendaForImport,
  agendaReadRoleTimes,
  AGENDA_FILE_ACCEPT,
  AGENDA_FILE_MAX_BYTES,
  AGENDA_IMPORT_ENDPOINT,
  AGENDA_ITEMS_MAX,
  AGENDA_READ_MESSAGES,
} from '../agendaImport.js';
import { ROLE_OPTIONS } from '../timingRules.js';
import { getEntitlement, resetEntitlementForTests, setEntitlement } from '../entitlement.js';

// The two sample agendas at the repo root, the ones the demo and the e2e suite paste.
const demo = (name) => readFileSync(path.resolve(__dirname, '../../..', name), 'utf8');
const EASYSPEAK_DEMO = demo('demo-agenda-easyspeak.txt');
const SIMPLE_DEMO = demo('demo-agenda-simple.txt');

describe('matchAgendaFormat: EasySpeak (#111 AC-1)', () => {
  it('reads every timed row of the demo EasySpeak agenda', () => {
    const match = matchAgendaFormat(EASYSPEAK_DEMO, ROLE_OPTIONS);

    expect(match.format).toBe('easyspeak');
    expect(match.strong).toBe(true);
    // The seven rows the EasySpeak tab added before #111, and the two its
    // parser dropped until it was fixed: the General Evaluator and the Ah Counter.
    expect(match.items.map((item) => [item.name, item.role, item.originalShortRole])).toEqual([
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

  it('carries the role as the agenda words it as the role text', () => {
    const match = matchAgendaFormat('Grammarian\tPriya Sharma\n1st Speaker\tSarah Chen', ROLE_OPTIONS);
    expect(match.items).toEqual([
      { name: 'Priya Sharma', role: 'Short Roles', roleText: 'Grammarian', originalShortRole: 'Grammarian' },
      { name: 'Sarah Chen', role: 'Standard Speech', roleText: '1st Speaker', originalShortRole: null },
    ]);
  });

  it("gives an EasySpeak row a role from the user's list only: their own role of that name, else the built-in they still have", () => {
    const text = 'Grammarian\tPriya Sharma\n1st Speaker\tSarah Chen\nGeneral Evaluator\tMichael Lee\nJoke Master\tSam Lee';
    // Their own Grammarian beside the built-ins: it wins over "Short Roles - Grammarian".
    expect(matchAgendaFormat(text, [...ROLE_OPTIONS, 'Grammarian']).items).toEqual([
      { name: 'Priya Sharma', role: 'Grammarian', roleText: 'Grammarian', originalShortRole: null },
      { name: 'Sarah Chen', role: 'Standard Speech', roleText: '1st Speaker', originalShortRole: null },
      { name: 'Michael Lee', role: 'General Evaluation', roleText: 'General Evaluator', originalShortRole: null },
    ]);
    // Every built-in removed: a row lands on a role of theirs with its name, or on none.
    expect(matchAgendaFormat(text, ['Grammarian', 'Joke Master', '1min Role']).items).toEqual([
      { name: 'Priya Sharma', role: 'Grammarian', roleText: 'Grammarian', originalShortRole: null },
      { name: 'Sarah Chen', role: null, roleText: '1st Speaker', originalShortRole: null },
      { name: 'Michael Lee', role: null, roleText: 'General Evaluator', originalShortRole: null },
      { name: 'Sam Lee', role: 'Joke Master', roleText: 'Joke Master', originalShortRole: null },
    ]);
  });

  it('still reads an EasySpeak agenda when it is given no roles: every row then needs one', () => {
    const match = matchAgendaFormat(EASYSPEAK_DEMO);
    expect(match.format).toBe('easyspeak');
    expect(match.items).toHaveLength(9);
    expect(match.items.every((item) => item.role === null && item.roleText)).toBe(true);
  });

  it('knows it by either of the lines EasySpeak prints above its table', () => {
    expect(matchAgendaFormat('Actual Meeting Roles\nGrammarian\tGrace Lee', ROLE_OPTIONS)).toMatchObject({
      format: 'easyspeak',
      items: [{ name: 'Grace Lee', role: 'Short Roles' }],
    });
    expect(matchAgendaFormat('Role\tCL\tPresenter\n1st Speaker\tAlice', ROLE_OPTIONS).items).toHaveLength(1);
    // "Role  Name" is anybody's table header, not EasySpeak's.
    expect(matchAgendaFormat('Role\tName\nOpening\tJane Doe', ROLE_OPTIONS).format).toBeNull();
  });

  it('takes one "1st Speaker" row as enough, however many lines of details follow it', () => {
    // A single speaker copied with the speech details: two of the three lines end in brackets.
    const one = '1st Speaker\tSarah Chen\nIcebreaker (#1 Pathways: Ice Breaker, Dynamic Leadership)\n(4:00-6:00 min)';
    expect(matchAgendaFormat(one, ROLE_OPTIONS)).toMatchObject({ format: 'easyspeak', items: [{ name: 'Sarah Chen', role: 'Ice Breaker' }] });

    // Three speakers, six lines of details each, no header: role rows are a seventh of the lines.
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
    const three = [block('1st', 'A One'), block('2nd', 'B Two'), block('3rd', 'C Three')].join('\n');
    const match = matchAgendaFormat(three, ROLE_OPTIONS);
    expect(match.format).toBe('easyspeak');
    expect(match.items.map((item) => item.name)).toEqual(['A One', 'B Two', 'C Three']);
  });

  it('takes its other roles by their numbers: role and name on separate lines', () => {
    const match = matchAgendaFormat('Timer\nShuhao Zhang\nGrammarian\nPriya Sharma', ROLE_OPTIONS);
    expect(match).toMatchObject({ format: 'easyspeak', items: [{ name: 'Priya Sharma', role: 'Short Roles' }] });
  });

  it('takes a single pasted row', () => {
    const match = matchAgendaFormat('General Evaluator\tCarol', ROLE_OPTIONS);
    expect(match.format).toBe('easyspeak');
    expect(match.items).toMatchObject([{ name: 'Carol', role: 'General Evaluation' }]);
  });

  it('takes the role on one line and the name on the next', () => {
    const match = matchAgendaFormat('1st Speaker\nAlice\n1st Evaluator\nBob', ROLE_OPTIONS);
    expect(match.format).toBe('easyspeak');
    expect(match.items.map((item) => item.name)).toEqual(['Alice', 'Bob']);
  });

  it('stays EasySpeak when most lines are speech details ending in brackets', () => {
    const text = [
      '1st Speaker\tSarah Chen',
      'Icebreaker (#1 Pathways: Ice Breaker, Dynamic Leadership)',
      '(4:00-6:00 min)',
      '2nd Speaker\tJames Wilson',
      'Speaking is Fun (#2 Pathways: Evaluation and Feedback, Effective Coaching)',
      '(5:00-7:00 min)',
    ].join('\n');
    const match = matchAgendaFormat(text, ROLE_OPTIONS);
    expect(match.format).toBe('easyspeak');
    expect(match.items.map((item) => item.name)).toEqual(['Sarah Chen', 'James Wilson']);
  });

  it('claims nothing when EasySpeak would read nobody, so the dialog is never a dead end', () => {
    // Only roles the timer skips.
    expect(matchAgendaFormat('Toastmaster\tRachel Adams\nTimer\tSam Lee', ROLE_OPTIONS).format).toBeNull();
    // Rows its parser cannot read: a speaker and an evaluator need their number.
    const bare = 'Toastmaster\tAlice\nTimer\tBob\nSpeaker\tCarol\nSpeaker\tDan\nEvaluator\tErin\nEvaluator\tFrank';
    expect(matchAgendaFormat(bare, ROLE_OPTIONS)).toEqual({ format: null, strong: false, items: [] });
  });

  it('does not read a club\'s own role table for the two rows EasySpeak happens to know', () => {
    // "Speaker 1", not "1st Speaker": the EasySpeak parser would return the
    // General Evaluator and the Grammarian and drop the three people before them.
    const table = [
      'Role\tName',
      'Toastmaster\tAlice',
      'Speaker 1\tBob',
      'Speaker 2\tCarol',
      'Evaluator 1\tDan',
      'General Evaluator\tFrank',
      'Grammarian\tGrace',
    ].join('\n');
    expect(matchAgendaFormat(table, ROLE_OPTIONS)).toEqual({ format: null, strong: false, items: [] });
  });

  it('reads Windows line endings', () => {
    const match = matchAgendaFormat('1st Speaker\tAlice\r\n2nd Speaker\tBob\r\n', ROLE_OPTIONS);
    expect(match.items.map((item) => item.name)).toEqual(['Alice', 'Bob']);
  });
});

describe('matchAgendaFormat: "Name (Role)" (#111 AC-2)', () => {
  it('reads the demo "Name (Role)" agenda as the Simple Format tab did', () => {
    const match = matchAgendaFormat(SIMPLE_DEMO, ROLE_OPTIONS);
    expect(match.format).toBe('simple');
    expect(match.strong).toBe(true);
    expect(match.items).toEqual([
      { name: 'Sarah Chen', role: 'Ice Breaker', roleText: 'Ice Breaker' },
      { name: 'James Wilson', role: 'Standard Speech', roleText: 'Standard Speech' },
      { name: 'Maria Garcia', role: 'Standard Speech', roleText: 'Standard Speech' },
      { name: 'David Kim', role: 'Table Topics Speech', roleText: 'Table Topics Speech' },
      { name: 'Lisa Zhang', role: 'Table Topics Speech', roleText: 'Table Topics Speech' },
      { name: 'Ryan Patel', role: 'Table Topics Speech', roleText: 'Table Topics Speech' },
      { name: 'Emily Brown', role: 'Speech Evaluation', roleText: 'Speech Evaluation' },
      { name: 'Alex Thompson', role: 'Speech Evaluation', roleText: 'Speech Evaluation' },
      { name: 'Michael Lee', role: 'General Evaluation', roleText: 'General Evaluation' },
    ]);
  });

  it('does not take a schedule for "Name (Role)" because its lines end in "(5-7 min)"', () => {
    const schedule = [
      'Riverside Speakers',
      '7:10 Speech 1: Amara Nwosu (4-6 min)',
      '7:20 Speech 2: Dmitri Volkov (5-7 min)',
      '7:30 Evaluation: Sofia Marchetti (2-3 min)',
    ].join('\n');
    expect(matchAgendaFormat(schedule, ROLE_OPTIONS)).toEqual({ format: null, strong: false, items: [] });
  });

  it('is not fooled by an EasySpeak role word inside the brackets or the name', () => {
    const match = matchAgendaFormat('Sam (General Evaluator)\nTim Timer (Standard Speech)\nToastmaster Rachel (Ice Breaker)', ROLE_OPTIONS);
    expect(match.format).toBe('simple');
    expect(match.items).toEqual([
      { name: 'Sam', role: null, roleText: 'General Evaluator' },
      { name: 'Tim Timer', role: 'Standard Speech', roleText: 'Standard Speech' },
      { name: 'Toastmaster Rachel', role: 'Ice Breaker', roleText: 'Ice Breaker' },
    ]);
  });

  it('guesses no role: brackets that name no listed role stay unmatched (#91)', () => {
    const match = matchAgendaFormat('Dominique - General Evaluation (Closing)\nLee (Moment of Reflection)', ROLE_OPTIONS);
    expect(match.items.map((item) => item.role)).toEqual([null, null]);
  });

  it('takes a title line along with the bracketed lines, as today', () => {
    const match = matchAgendaFormat('Meeting 12 Nov\nJohn (Ice Breaker)\nSarah (Standard Speech)', ROLE_OPTIONS);
    expect(match.format).toBe('simple');
    expect(match.strong).toBe(true);
    expect(match.items).toHaveLength(3);
  });
});

describe('matchAgendaFormat: a plain list of names (#111 AC-4)', () => {
  it('takes one short line per speaker, each with no role, and says the match is weak', () => {
    const match = matchAgendaFormat('Alice Johnson\nBob\n\nCarol - Ice Breaker', ROLE_OPTIONS);
    expect(match.format).toBe('simple');
    expect(match.strong).toBe(false);
    expect(match.items).toEqual([
      { name: 'Alice Johnson', role: null, roleText: '' },
      { name: 'Bob', role: null, roleText: '' },
      { name: 'Carol - Ice Breaker', role: null, roleText: '' },
    ]);
  });
});

describe('matchAgendaFormat: text in no known format (#111 AC-5)', () => {
  it('claims nothing for a schedule with clock times', () => {
    const text = [
      '6:30 PM  Call to order, Sergeant at Arms: Mike',
      '6:35 PM  Toastmaster of the Evening: Sarah',
      'Speech 1: "My Journey" by John Smith, 5 to 7 minutes',
    ].join('\n');
    expect(matchAgendaFormat(text, ROLE_OPTIONS)).toEqual({ format: null, strong: false, items: [] });
  });

  it('claims nothing for long lines of prose', () => {
    const text =
      'Hi all, here is the line-up for Tuesday: John opens with his Ice Breaker, then Sarah gives her fourth speech and Mike evaluates both of them.\nSee you there';
    expect(matchAgendaFormat(text, ROLE_OPTIONS).format).toBeNull();
  });

  it('does not take a club\'s own agenda for EasySpeak because two of its lines are role names', () => {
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
    expect(matchAgendaFormat(text, ROLE_OPTIONS)).toEqual({ format: null, strong: false, items: [] });
  });

  it('claims nothing for a table whose rows are not EasySpeak roles', () => {
    expect(matchAgendaFormat('Opening\tJane Doe\nWord of the day\tRaj Patel', ROLE_OPTIONS).format).toBeNull();
  });

  it('claims nothing for text with a line no agenda row could be, however it is shaped', () => {
    const endless = `Ana (Ice Breaker)\n${'('.repeat(2001)}`;
    const started = Date.now();
    expect(matchAgendaFormat(endless, ROLE_OPTIONS)).toEqual({ format: null, strong: false, items: [] });
    expect(matchAgendaFormat(`1st Speaker\tAlice\n2nd Speaker\t${'x'.repeat(2001)}`, ROLE_OPTIONS).format).toBeNull();
    // Not handed to a parser at all, so it costs nothing.
    expect(Date.now() - started).toBeLessThan(200);
    // A long line that is still a line is read as before.
    expect(matchAgendaFormat(`Ana (Ice Breaker)\nBen ${'b'.repeat(1900)} (Standard Speech)`, ROLE_OPTIONS).format).toBe('simple');
  });

  it('claims nothing for empty text', () => {
    expect(matchAgendaFormat('', ROLE_OPTIONS)).toEqual({ format: null, strong: false, items: [] });
    expect(matchAgendaFormat('  \n \t ', ROLE_OPTIONS).format).toBeNull();
    expect(matchAgendaFormat(undefined).format).toBeNull();
  });
});

describe('matchAgendaFormat, strict: a file nobody has looked at (#111 AC-9)', () => {
  const strict = (text, roles = ROLE_OPTIONS) => matchAgendaFormat(text, roles, { strict: true });

  it('takes EasySpeak only by its own header', () => {
    expect(strict('Actual Meeting Roles\nRole\tCL\tPresenter\n1st Speaker\t\tSarah Chen\nGrammarian\t\tPriya Sharma')).toMatchObject({
      format: 'easyspeak',
      items: [{ name: 'Sarah Chen' }, { name: 'Priya Sharma' }],
    });
    // The demo file has the rows but not the header: good enough for a paste, not for a file.
    expect(matchAgendaFormat(EASYSPEAK_DEMO, ROLE_OPTIONS).format).toBe('easyspeak');
    expect(strict(EASYSPEAK_DEMO).format).toBeNull();
    expect(strict('1st Speaker\tAlice\n2nd Speaker\tBob').format).toBeNull();
  });

  it('takes "Name (Role)" only when most roles are the user\'s and no line is a schedule\'s', () => {
    expect(strict(SIMPLE_DEMO).items).toHaveLength(9);
    expect(strict('Ana (Ice Breaker)\nBen (Standard Speech)\nCy (Keynote)').format).toBe('simple');
    // Brackets that name none of the user's roles could be anything.
    expect(strict('Ana (Opening)\nBen (Closing)\nCy (Standard Speech)').format).toBeNull();
    // One clock time is enough to doubt it.
    expect(strict('7:10 Ana (Ice Breaker)\nBen (Standard Speech)\nCy (Standard Speech)').format).toBeNull();
  });

  it('never takes a list of short lines, a home-made table or a schedule', () => {
    expect(strict('Alice\nBob\nCarol').format).toBeNull();
    expect(strict('Role\tName\nToastmaster\tAlice\nSpeaker 1\tBob\nGeneral Evaluator\tFrank\nGrammarian\tGrace').format).toBeNull();
    expect(strict('7:10 Speech 1: Amara Nwosu (4-6 min)\n7:20 Speech 2: Dmitri Volkov (5-7 min)').format).toBeNull();
    expect(strict('Timer\nShuhao Zhang\nGrammarian\nPriya Sharma').format).toBeNull();
  });
});

describe('matchAgendaFormat: what it costs on the worst text it accepts', () => {
  // Each of these took seconds before the patterns behind them were made one
  // pass (2.2 s, 0.24 s and 0.24 s on 18 to 20 KB). The budget is generous on
  // purpose: it fails on a pattern that backtracks, not on a slow machine.
  const within = (ms, run) => {
    const started = performance.now();
    run();
    expect(performance.now() - started).toBeLessThan(ms);
  };
  const longLines = (line) => Array.from({ length: 9 }, () => line).join('\n');

  it('reads brackets and hashes without backtracking through them', () => {
    const text = `Actual Meeting Roles\n1st Speaker\tA\n${longLines('('.repeat(999) + '#1'.repeat(499))}`;
    within(400, () => matchAgendaFormat(text, ROLE_OPTIONS, { strict: true }));
    within(400, () => matchAgendaFormat(text, ROLE_OPTIONS));
  });

  it('trims long runs of spaces and tabs in one pass', () => {
    within(400, () => matchAgendaFormat(`${'\t'.repeat(19_999)}x`, ROLE_OPTIONS));
    within(400, () => matchAgendaFormat(longLines(`${' '.repeat(1998)}x`), ROLE_OPTIONS));
    within(400, () => matchAgendaFormat(longLines(`timer${' '.repeat(1990)}x`), ROLE_OPTIONS));
  });

  it('stays bounded on unclosed brackets, the Simple parser\'s worst case', () => {
    within(400, () => matchAgendaFormat(longLines(`A (x)\n${'('.repeat(1999)}`), ROLE_OPTIONS));
  });

  it("looks a line up in the user's roles without going through the list for each line", () => {
    // Sixty roles of the user's own, and an EasySpeak text in the shortest
    // lines it can have, ten times as long as the Worker lets a file's text
    // be. Going through the list for every line cost 110 to 130 ms on the
    // Worker's 20,000 characters, so over a second here; with each role's
    // words worked out once it is about 3 ms there and 30 ms here.
    const roles = Array.from({ length: 60 }, (_, i) => `Custom Role Number ${i} With Several Words`);
    const header = 'Actual Meeting Roles\n1st Speaker\tA\n';
    const oneWord = header + Array.from({ length: 66_000 }, () => 'ab').join('\n');
    const twoCells = header + Array.from({ length: 39_900 }, () => 'x\ty').join('\n');
    within(400, () => matchAgendaFormat(oneWord, roles, { strict: true }));
    within(400, () => matchAgendaFormat(twoCells, roles, { strict: true }));
  });
});

describe('agendaFileType and agendaFileProblem', () => {
  it('knows the documents by extension and a photo by extension or MIME type', () => {
    expect(agendaFileType({ name: 'Agenda Nov.PDF' })).toMatchObject({ extension: 'pdf', kind: 'document' });
    expect(agendaFileType({ name: 'agenda.docx' })).toMatchObject({ kind: 'document' });
    expect(agendaFileType({ name: 'roles.xlsx' })).toMatchObject({ kind: 'document' });
    expect(agendaFileType({ name: 'roles.csv' })).toMatchObject({ kind: 'text' });
    expect(agendaFileType({ name: 'IMG_0042.JPG' })).toMatchObject({ extension: 'jpg', kind: 'image', mime: 'image/jpeg' });
    // A screenshot pasted from the clipboard arrives as "image.png" or with no name at all.
    expect(agendaFileType({ name: '', type: 'image/png' })).toMatchObject({ extension: 'png', kind: 'image' });
  });

  it('refuses what the reader cannot take', () => {
    expect(agendaFileType({ name: 'agenda.doc' })).toBeNull();
    expect(agendaFileType({ name: 'agenda.pptx' })).toBeNull();
    expect(agendaFileType({ name: 'photo.heic', type: 'image/heic' })).toBeNull();
    expect(agendaFileProblem({ name: 'agenda.pages', size: 10 })).toBe('unsupported');
    expect(agendaFileProblem({ name: 'agenda.pdf', size: AGENDA_FILE_MAX_BYTES + 1 })).toBe('too_large');
    expect(agendaFileProblem({ name: 'agenda.pdf', size: AGENDA_FILE_MAX_BYTES })).toBeNull();
  });

  it('offers every image and the documents in the file picker', () => {
    expect(AGENDA_FILE_ACCEPT.split(',')).toEqual(
      expect.arrayContaining(['image/*', '.pdf', '.docx', '.xlsx', '.xls', '.csv', '.txt'])
    );
  });
});

describe('normalizeAgendaItems', () => {
  it('keeps name, role and role text, trimmed, and drops rows with no name', () => {
    expect(
      normalizeAgendaItems([
        { name: '  Sarah   Chen ', role: 'Ice Breaker', roleText: '1st Speaker' },
        { name: '', role: 'Timer' },
        { name: 'Raj', role: null, roleText: 'Word of the day' },
        { name: 'Priya', role: 'Short Roles', roleText: 'Grammarian', originalShortRole: 'Grammarian' },
        null,
        'nonsense',
      ])
    ).toEqual([
      { name: 'Sarah Chen', role: 'Ice Breaker', roleText: '1st Speaker' },
      { name: 'Raj', role: null, roleText: 'Word of the day' },
      { name: 'Priya', role: 'Short Roles', roleText: 'Grammarian', originalShortRole: 'Grammarian' },
    ]);
  });

  it('caps the rows and the lengths, and takes nothing from a non-array', () => {
    const many = Array.from({ length: AGENDA_ITEMS_MAX + 10 }, (_, i) => ({ name: `Speaker ${i}`, role: 'A' }));
    expect(normalizeAgendaItems(many)).toHaveLength(AGENDA_ITEMS_MAX);
    expect(normalizeAgendaItems([{ name: 'x'.repeat(500) }])[0].name).toHaveLength(80);
    expect(normalizeAgendaItems({ name: 'A' })).toEqual([]);
  });
});

describe('requestAgendaRead', () => {
  const answer = (body, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
  const ITEMS = [{ name: 'Sarah Chen', role: 'Ice Breaker', roleText: '1st Speaker' }];

  it('posts a text and the role list as JSON, with the session token', async () => {
    const fetchImpl = answer({ items: ITEMS, via: 'ai', provider: 'workers-ai' });
    const result = await requestAgendaRead({ text: 'some agenda', roles: ['Ice Breaker'], getToken: () => 'tok', fetchImpl });

    expect(result).toEqual({ ok: true, items: ITEMS, via: 'ai', provider: 'workers-ai' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(AGENDA_IMPORT_ENDPOINT);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual({ text: 'some agenda', roles: ['Ice Breaker'] });
  });

  it('posts a file as a form, and leaves the Content-Type to the browser', async () => {
    const fetchImpl = answer({ items: ITEMS, via: 'easyspeak', provider: null });
    const file = new File(['%PDF-1.7'], 'agenda.pdf', { type: 'application/pdf' });
    const result = await requestAgendaRead({ files: [file], roles: ['Ice Breaker'], fetchImpl });

    expect(result).toMatchObject({ ok: true, via: 'easyspeak', provider: null });
    const [, init] = fetchImpl.mock.calls[0];
    expect(init.headers).toEqual({});
    expect(init.body).toBeInstanceOf(FormData);
    expect(init.body.get('file').name).toBe('agenda.pdf');
    expect(JSON.parse(init.body.get('roles'))).toEqual(['Ice Breaker']);
    expect(init.body.has('roleTimes')).toBe(false);
  });

  it('sends the times of the listed roles beside them, as JSON and in a form', async () => {
    const roleTimes = { 'Ice Breaker': [240, 300, 360], 'Not Listed': [1, 2, 3] };
    const asText = answer({ items: ITEMS });
    await requestAgendaRead({ text: 'some agenda', roles: ['Ice Breaker', '1min Role'], roleTimes, fetchImpl: asText });
    expect(JSON.parse(asText.mock.calls[0][1].body)).toEqual({
      text: 'some agenda',
      roles: ['Ice Breaker', '1min Role'],
      roleTimes: { 'Ice Breaker': [240, 300, 360] },
    });

    const asFile = answer({ items: ITEMS });
    const file = new File(['%PDF-1.7'], 'agenda.pdf', { type: 'application/pdf' });
    await requestAgendaRead({ files: [file], roles: ['Ice Breaker'], roleTimes, fetchImpl: asFile });
    expect(JSON.parse(asFile.mock.calls[0][1].body.get('roleTimes'))).toEqual({ 'Ice Breaker': [240, 300, 360] });
  });

  it('sends no times when none of the listed roles has any', async () => {
    const fetchImpl = answer({ items: ITEMS });
    await requestAgendaRead({ text: 'x', roles: ['Ice Breaker'], roleTimes: { 'Not Listed': [1, 2, 3] }, fetchImpl });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ text: 'x', roles: ['Ice Breaker'] });
  });

  it.each([
    [401, {}, 'signed_out'],
    [402, { error: 'upgrade_required', entitlement: { plan: 'free' } }, 'upgrade_required'],
    [404, { error: 'Not found' }, 'unreleased'],
    [400, { error: 'invalid' }, 'invalid'],
    [413, { error: 'too_large' }, 'too_large'],
    [413, { error: 'text_too_long' }, 'text_too_long'],
    [415, { error: 'unsupported' }, 'unsupported'],
    [422, { error: 'no_text' }, 'no_text'],
    [422, { error: 'unreadable' }, 'unreadable'],
    [422, { error: 'no_speakers' }, 'no_speakers'],
    [429, { error: 'rate_limited' }, 'rate_limited'],
    [429, { error: 'daily_limit' }, 'daily_limit'],
    [502, { error: 'unavailable' }, 'unavailable'],
  ])('turns a %i %j into the reason "%s"', async (status, body, reason) => {
    const result = await requestAgendaRead({ text: 'x', fetchImpl: answer(body, status) });
    expect(result).toMatchObject({ ok: false, reason, status });
    expect(AGENDA_READ_MESSAGES[reason]).toBeTruthy();
  });

  it('hands back the entitlement a 402 carries', async () => {
    const entitlement = { plan: 'free', entitled: false };
    const result = await requestAgendaRead({ text: 'x', fetchImpl: answer({ error: 'upgrade_required', entitlement }, 402) });
    expect(result.entitlement).toEqual(entitlement);
  });

  it('treats a 200 with no usable rows as "no speakers"', async () => {
    expect(await requestAgendaRead({ text: 'x', fetchImpl: answer({ items: [] }) })).toMatchObject({ ok: false, reason: 'no_speakers' });
    expect(await requestAgendaRead({ text: 'x', fetchImpl: answer({ items: [{ name: '' }] }) })).toMatchObject({ ok: false, reason: 'no_speakers' });
  });

  it('never rejects: a network error or an HTML error page is "unavailable"', async () => {
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await requestAgendaRead({ text: 'x', fetchImpl: down })).toEqual({ ok: false, reason: 'unavailable', status: 0, entitlement: null });
    const html = vi.fn(async () => new Response('<html>Bad gateway</html>', { status: 502 }));
    expect(await requestAgendaRead({ text: 'x', fetchImpl: html })).toMatchObject({ ok: false, reason: 'unavailable', status: 502 });
  });

  it('has a message for every reason, and a fallback for an unknown one', () => {
    expect(agendaReadMessage('no_text')).toMatch(/scan/);
    expect(agendaReadMessage('something_new')).toBe(AGENDA_READ_MESSAGES.unavailable);
  });
});

describe('agendaImageBands and prepareAgendaImages', () => {
  const canvasStub = () => {
    const drawn = [];
    const makeCanvas = (width, height) => ({
      width,
      height,
      getContext: () => ({ fillRect: () => {}, drawImage: (...args) => drawn.push(args.slice(1)) }),
      toBlob: (resolve, type) => resolve(new Blob(['jpeg-bytes'], { type })),
    });
    return { makeCanvas, drawn };
  };

  it('cuts a tall page into overlapping bands and leaves a wide one whole', () => {
    expect(agendaImageBands(1600, 1000)).toEqual([[0, 1]]);
    expect(agendaImageBands(1000, 1100)).toEqual([[0, 1]]);
    // A portrait page: two bands that share the middle sixth.
    expect(agendaImageBands(3000, 4000)).toEqual([[0, 0.58], [0.42, 0.58]]);
    // A long screenshot: three.
    expect(agendaImageBands(1000, 3000)).toEqual([[0, 0.4], [0.3, 0.4], [0.6, 0.4]]);
  });

  it('sends a portrait photo as two JPEG bands, each within the long-edge limit', async () => {
    const { makeCanvas, drawn } = canvasStub();
    const photo = new File([new Uint8Array(3_000_000)], 'IMG_0042.png', { type: 'image/png' });
    const out = await prepareAgendaImages(photo, { decode: async () => ({ width: 3000, height: 4000 }), makeCanvas });

    expect(out.map((file) => [file.name, file.type])).toEqual([
      ['agenda-1.jpg', 'image/jpeg'],
      ['agenda-2.jpg', 'image/jpeg'],
    ]);
    // source x, y, width, height -> canvas x, y, width, height
    expect(drawn).toEqual([
      [0, 0, 3000, 2320, 0, 0, 1600, 1237],
      [0, 1680, 3000, 2320, 0, 0, 1600, 1237],
    ]);
  });

  it('scales a wide photo down in one piece', async () => {
    const { makeCanvas, drawn } = canvasStub();
    const photo = new File([new Uint8Array(3_000_000)], 'IMG_0042.jpg', { type: 'image/jpeg' });
    const out = await prepareAgendaImages(photo, { decode: async () => ({ width: 4000, height: 3000 }), makeCanvas });

    expect(out.map((file) => file.name)).toEqual(['agenda.jpg']);
    expect(drawn).toEqual([[0, 0, 4000, 3000, 0, 0, 1600, 1200]]);
  });

  it('lets the decoded picture go on every path', async () => {
    const { makeCanvas } = canvasStub();
    const decoded = (width, height) => {
      const picture = { width, height, close: vi.fn() };
      return { picture, decode: async () => picture };
    };
    const photo = new File([new Uint8Array(3_000_000)], 'IMG.jpg', { type: 'image/jpeg' });
    const small = new File([new Uint8Array(2000)], 'shot.png', { type: 'image/png' });

    const cut = decoded(3000, 4000);
    await prepareAgendaImages(photo, { decode: cut.decode, makeCanvas });
    expect(cut.picture.close).toHaveBeenCalledTimes(1);

    const untouched = decoded(800, 600);
    await prepareAgendaImages(small, { decode: untouched.decode, makeCanvas });
    expect(untouched.picture.close).toHaveBeenCalledTimes(1);

    const empty = decoded(0, 0);
    await prepareAgendaImages(photo, { decode: empty.decode, makeCanvas });
    expect(empty.picture.close).toHaveBeenCalledTimes(1);

    const failing = decoded(3000, 4000);
    const noBlob = (width, height) => ({ width, height, getContext: () => ({ fillRect: () => {}, drawImage: () => {} }), toBlob: (resolve) => resolve(null) });
    expect(await prepareAgendaImages(photo, { decode: failing.decode, makeCanvas: noBlob })).toEqual([photo]);
    expect(failing.picture.close).toHaveBeenCalledTimes(1);
  });

  it('leaves a small picture and an undecodable file as they are', async () => {
    const { makeCanvas } = canvasStub();
    const small = new File([new Uint8Array(2000)], 'shot.png', { type: 'image/png' });
    expect(await prepareAgendaImages(small, { decode: async () => ({ width: 800, height: 600 }), makeCanvas })).toEqual([small]);

    const broken = new File([new Uint8Array(10)], 'photo.jpg', { type: 'image/jpeg' });
    expect(await prepareAgendaImages(broken, { decode: async () => { throw new Error('cannot decode'); }, makeCanvas })).toEqual([broken]);
  });
});

describe('agendaReadRoleTimes', () => {
  const RULES = {
    'Ice Breaker': { green: 240, yellow: 300, red: 360, graceAfterRed: 30 },
    '1min Role': { green: 30, yellow: 45, red: 60, graceAfterRed: 15 },
    Custom: { green: 30, yellow: 45, red: 60 },
    'Not In The List': { green: 60, yellow: 90, red: 120 },
    Falling: { green: 90, yellow: 60, red: 120 },
    Texty: { green: '30', yellow: 45, red: 60 },
    Zero: { green: 0, yellow: 0, red: 0 },
    // A break's rule counts it down: green at 60% of its length, red at the end.
    'Take a Break': { green: 360, yellow: 480, red: 600, countdown: true },
  };

  it('gives green, yellow and red in seconds for each role a read may set', () => {
    // Custom is never offered to the reader, and a break's times are not a slot's length.
    expect(agendaReadRoleTimes(['Ice Breaker', '1min Role', 'Custom', 'Take a Break'], RULES)).toEqual({
      'Ice Breaker': [240, 300, 360],
      '1min Role': [30, 45, 60],
    });
  });

  it('leaves out a role whose times are not three rising numbers', () => {
    expect(agendaReadRoleTimes(['Falling', 'Texty', 'Zero', 'No Rule'], RULES)).toEqual({});
    expect(agendaReadRoleTimes(['Ice Breaker'], null)).toEqual({});
    expect(agendaReadRoleTimes(null, RULES)).toEqual({});
  });

  it('reads only a rule the list itself holds', () => {
    expect(agendaReadRoleTimes(['toString', 'constructor', '__proto__'], RULES)).toEqual({});
  });
});

describe('readAgendaForImport', () => {
  const answer = (body, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
  const ITEMS = [{ name: 'Sarah Chen', role: 'Ice Breaker', roleText: '1st Speaker' }];
  const band = (name) => new File(['jpeg'], name, { type: 'image/jpeg' });

  it("passes the roles' times on with the read", async () => {
    const fetchImpl = answer({ items: ITEMS, via: 'ai', provider: 'workers-ai' });
    await readAgendaForImport({ text: 'x', roles: ['Ice Breaker'], roleTimes: { 'Ice Breaker': [240, 300, 360] }, fetchImpl });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).roleTimes).toEqual({ 'Ice Breaker': [240, 300, 360] });
  });

  it('sends a photo as the bands it was cut into', async () => {
    const fetchImpl = answer({ items: ITEMS, via: 'ai', provider: 'workers-ai' });
    const prepare = vi.fn(async () => [band('agenda-1.jpg'), band('agenda-2.jpg')]);
    const photo = new File([new Uint8Array(9_000_000)], 'IMG_0042.heic', { type: 'image/heic' });

    const result = await readAgendaForImport({ file: photo, roles: ['Ice Breaker'], fetchImpl, prepare });

    expect(result.ok).toBe(true);
    expect(prepare).toHaveBeenCalledWith(photo);
    expect(fetchImpl.mock.calls[0][1].body.getAll('file').map((file) => file.name)).toEqual(['agenda-1.jpg', 'agenda-2.jpg']);
  });

  it('sends a document as it is, without trying to decode it', async () => {
    const fetchImpl = answer({ items: ITEMS, via: 'simple', provider: null });
    const prepare = vi.fn();
    const pdf = new File(['%PDF'], 'agenda.pdf', { type: 'application/pdf' });

    await readAgendaForImport({ file: pdf, fetchImpl, prepare });

    expect(prepare).not.toHaveBeenCalled();
    expect(fetchImpl.mock.calls[0][1].body.getAll('file')).toHaveLength(1);
  });

  it('asks for the AI\'s reading of a file when told to skip the format match', async () => {
    const fetchImpl = answer({ items: ITEMS, via: 'ai', provider: 'workers-ai' });
    const pdf = new File(['%PDF'], 'agenda.pdf', { type: 'application/pdf' });

    await readAgendaForImport({ file: pdf, forceAi: true, fetchImpl });
    expect(fetchImpl.mock.calls[0][1].body.get('mode')).toBe('ai');

    await readAgendaForImport({ file: pdf, fetchImpl });
    expect(fetchImpl.mock.calls[1][1].body.get('mode')).toBeNull();
  });

  it('refuses a text past the limit without sending it, and says it is the text that is too long', async () => {
    const fetchImpl = answer({ items: ITEMS });
    const result = await readAgendaForImport({ text: 'x'.repeat(20_001), fetchImpl });

    expect(result).toMatchObject({ ok: false, reason: 'text_too_long' });
    expect(result.message).toMatch(/too long to read in one go/);
    expect(result.message).not.toMatch(/5 MB/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ['a type the reader does not take', new File(['x'], 'slides.pptx'), 'unsupported'],
    ['a photo that could not be decoded into a type it takes', new File(['x'], 'IMG.heic', { type: 'image/heic' }), 'unsupported'],
    ['a document over the limit', new File([new Uint8Array(AGENDA_FILE_MAX_BYTES + 1)], 'agenda.pdf'), 'too_large'],
  ])('refuses %s without sending it, with the message to show', async (_name, file, reason) => {
    const fetchImpl = answer({ items: ITEMS });
    const result = await readAgendaForImport({ file, fetchImpl, prepare: async (given) => [given] });

    expect(result).toMatchObject({ ok: false, reason, message: AGENDA_READ_MESSAGES[reason] });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('adds the message to a failed read, and records the entitlement a 402 carries', async () => {
    resetEntitlementForTests();
    setEntitlement({ plan: 'pro', entitled: true });
    const fetchImpl = answer({ error: 'upgrade_required', entitlement: { plan: 'free', entitled: false } }, 402);

    const result = await readAgendaForImport({ text: 'x', fetchImpl });

    expect(result).toMatchObject({ ok: false, reason: 'upgrade_required', message: 'AI import is a Pro feature.' });
    expect(getEntitlement().plan).toBe('free');
  });
});
