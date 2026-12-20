import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import RolesBulkEditPanel, { useRolesBulkEdit } from './RolesBulkEdit.jsx';
// Test only: the component imports nothing but React (README.md). The real
// reader and diff make the stubs below behave as the apps' will, so a change
// to their shapes shows up here too.
import { diffRoleList, formatRoleList, mostlyRoleList, readRoleList } from '../shared/roleListText.js';

/**
 * Bulk edit roles' steps and what it draws for each, with the reader and diff
 * from packages/shared and everything else stubbed. What an applied review
 * does to the rules editor is tested in each app (EditRulesModal.test.jsx).
 */

afterEach(cleanup);

// The editor the dialog was opened from: three roles in its order.
const ORDER = ['Table Topics Speech', 'Standard Speech', 'Grammarian'];
const RULES = {
  'Table Topics Speech': { green: 60, yellow: 90, red: 120, graceAfterRed: 30 },
  'Standard Speech': { green: 300, yellow: 360, red: 420, graceAfterRed: 30 },
  Grammarian: { green: 60, yellow: 90, red: 120, graceAfterRed: 30 },
};
const PREFILL = formatRoleList(RULES, ORDER);
const NAMES = ['Table Topics Speech', 'Standard Speech', 'Grammarian', 'Ah Counter', 'Timer'];

// What the AI found in a meeting guide: a new role with times, one with none,
// a role the user has with new times (in its own spelling), and one the user
// has with no time given.
const AI_READ = {
  ok: true,
  via: 'ai',
  input: 'text',
  provider: 'workers-ai',
  roles: [
    { name: 'Ah Counter', green: 60, yellow: 90, red: 120 },
    { name: 'Timer', green: null, yellow: null, red: null },
    { name: 'standard speech', green: 240, yellow: 300, red: 360 },
    { name: 'Grammarian', green: null, yellow: null, red: null },
  ],
};

const PROSE = 'Our Ah Counter has a minute or two, and the Grammarian two to three minutes.';

function setup({ text = PREFILL, ...over } = {}, variant = 'modal') {
  const options = {
    read: vi.fn((value) => readRoleList(value, ORDER)),
    mostly: vi.fn(mostlyRoleList),
    diff: vi.fn((rows, opts) => diffRoleList(RULES, ORDER, rows, opts)),
    readWithAi: vi.fn(async () => AI_READ),
    ai: 'usable',
    onApply: vi.fn(),
    onUpgrade: vi.fn(),
    onDone: vi.fn(),
    track: vi.fn(),
    ...over,
  };
  let flow;
  function Harness() {
    flow = useRolesBulkEdit(options);
    return <RolesBulkEditPanel flow={flow} variant={variant} accept=".pdf,image/*" onCancel={() => flow.reset()} />;
  }
  const view = render(<Harness />);
  // Each host starts the dialog with the editor's roles in the format when it opens.
  act(() => flow.start(text));
  return { options, view, flow: () => flow };
}

const box = () => screen.getByRole('textbox', { name: 'Roles as text' });
const type = (text) => fireEvent.change(box(), { target: { value: text } });
const status = () => screen.getByRole('status').textContent;
const button = (name) => screen.getByRole('button', { name });
const checkbox = (name) => screen.getByRole('checkbox', { name });
const summary = () => screen.getByTestId('roles-bulk-summary').textContent;
const photo = () => new File(['jpeg'], 'IMG_0042.jpg', { type: 'image/jpeg' });
const pdf = () => new File(['%PDF'], 'roles.pdf', { type: 'application/pdf' });
const readCalls = (track) => track.mock.calls.filter(([event]) => event === 'roles_bulk_edit_read').map(([, props]) => props);

describe('opening', () => {
  it('holds the roles it was started with, one per line in the format', () => {
    setup();

    expect(box().value).toBe('Table Topics Speech: 1:00 / 1:30 / 2:00\nStandard Speech: 5:00 / 6:00 / 7:00\nGrammarian: 1:00 / 1:30 / 2:00\n');
    expect(status()).toBe('3 roles in the format.');
    expect(button('Review changes').disabled).toBe(false);
    expect(screen.getByText(/One role per line: name, then green \/ yellow \/ red\./).textContent).toBe(
      'One role per line: name, then green / yellow / red. Add + and a time for grace after red. Edit, paste over it, or upload a file. Nothing changes until you review and save.'
    );
  });

  it('starts over each time it opens', () => {
    const { flow } = setup();
    type('Ah Counter: 1:00 / 1:30 / 2:00');
    expect(status()).toBe('1 role in the format.');

    act(() => flow().start(PREFILL));
    expect(box().value).toBe(PREFILL);
  });

  it.each([
    ['an empty box', ''],
    ['blank lines and comments', '# Our roles\n\n#\n'],
  ])('has nothing to review for %s', (_, text) => {
    const { options } = setup({ text });

    expect(status()).toBe('Nothing here yet.');
    expect(button('Review changes').disabled).toBe(true);
    expect(screen.queryByTestId('roles-bulk-unrecognised')).toBeNull();
    expect(screen.queryByTestId('roles-bulk-problems')).toBeNull();
    fireEvent.click(button('Review changes'));
    expect(options.diff).not.toHaveBeenCalled();
  });
});

describe('a text in the format', () => {
  it('reviews the text as it was opened as no changes, and Done applies nothing (AC-3)', () => {
    const { options } = setup();
    fireEvent.click(button('Review changes'));

    expect(summary()).toBe('No changes');
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    fireEvent.click(button('Done'));

    expect(options.onApply).not.toHaveBeenCalled();
    expect(options.onDone).toHaveBeenCalledTimes(1);
    expect(options.readWithAi).not.toHaveBeenCalled();
    expect(options.track.mock.calls.map(([event]) => event)).toEqual(['roles_bulk_edit_read']);
  });

  it('lists what an edit adds, changes and removes, read on the device (AC-4)', () => {
    const { options } = setup();
    type('Table Topics Speech: 1:00 / 1:30 / 2:00\nStandard Speech: 4–6 min\nAh Counter: 1-2 min\n');
    fireEvent.click(button('Review changes'));

    expect(options.readWithAi).not.toHaveBeenCalled();
    expect(options.diff).toHaveBeenLastCalledWith(expect.any(Array), { source: 'format' });
    expect(summary()).toBe('1 added · 1 changed · 1 removed · 1 unchanged');
    expect(readCalls(options.track)).toEqual([{ via: 'format', input: 'text', provider: null, outcome: 'ok', rows: 3 }]);

    const added = within(screen.getByRole('list', { name: 'Added' })).getByRole('listitem');
    expect(added.textContent).toContain('Ah Counter');
    expect(added.textContent).toContain('1:00 / 1:30 / 2:00 · grace 0:30');
    const changed = within(screen.getByRole('list', { name: 'Changed' })).getByRole('listitem');
    // Grace is not part of this change, so it is not shown.
    expect(changed.textContent).toContain('5:00 / 6:00 / 7:00 → 4:00 / 5:00 / 6:00');
    expect(changed.textContent).not.toContain('grace');
    const removed = within(screen.getByRole('list', { name: 'Removed' })).getByRole('listitem');
    expect(removed.textContent).toContain('Grammarian');
    expect(removed.textContent).toContain('1:00 / 1:30 / 2:00');
    expect(removed.textContent).toContain('Removes the role');
  });

  it('starts a removal unticked, so a partial list removes nothing by accident (AC-7)', () => {
    const { options } = setup();
    type('Standard Speech: 4–6 min\nAh Counter: 1-2 min\n');
    fireEvent.click(button('Review changes'));

    expect(checkbox('Add Ah Counter').checked).toBe(true);
    expect(checkbox('Change Standard Speech').checked).toBe(true);
    expect(checkbox('Remove Table Topics Speech').checked).toBe(false);
    expect(checkbox('Remove Grammarian').checked).toBe(false);
    fireEvent.click(button('Apply 2 changes'));

    expect(options.onApply).toHaveBeenCalledWith({
      added: [{ name: 'Ah Counter', rules: { green: 60, yellow: 90, red: 120, graceAfterRed: 30 }, checkTimes: false }],
      changed: [
        {
          name: 'Standard Speech',
          from: { green: 300, yellow: 360, red: 420, graceAfterRed: 30 },
          to: { green: 240, yellow: 300, red: 360, graceAfterRed: 30 },
        },
      ],
      removed: [],
    });
    expect(options.track).toHaveBeenLastCalledWith('roles_bulk_edit_applied', { added: 1, changed: 1, removed: 0, unticked: 2 });
    expect(options.onDone).toHaveBeenCalledTimes(1);
  });

  it('applies only the ticked rows, counts them on the button, and has nothing to apply at none', () => {
    const { options } = setup();
    type('Standard Speech: 4–6 min\nAh Counter: 1-2 min\n');
    fireEvent.click(button('Review changes'));

    fireEvent.click(checkbox('Remove Grammarian'));
    expect(button('Apply 3 changes').disabled).toBe(false);
    fireEvent.click(checkbox('Add Ah Counter'));
    fireEvent.click(checkbox('Change Standard Speech'));
    expect(button('Apply 1 change').disabled).toBe(false);
    fireEvent.click(checkbox('Remove Grammarian'));
    expect(button('Apply 0 changes').disabled).toBe(true);
    fireEvent.click(button('Apply 0 changes'));
    expect(options.onApply).not.toHaveBeenCalled();

    fireEvent.click(checkbox('Remove Grammarian'));
    fireEvent.click(button('Apply 1 change'));
    expect(options.onApply).toHaveBeenCalledWith({
      added: [],
      changed: [],
      removed: [{ name: 'Grammarian', rules: { green: 60, yellow: 90, red: 120, graceAfterRed: 30 }, builtIn: false }],
    });
    expect(options.track).toHaveBeenLastCalledWith('roles_bulk_edit_applied', { added: 0, changed: 0, removed: 1, unticked: 3 });
  });

  it('shows the grace on both sides when the grace is what changed', () => {
    setup();
    type(PREFILL.replace('Standard Speech: 5:00 / 6:00 / 7:00', 'Standard Speech: 5:00 / 6:00 / 7:00 + 0:45'));
    fireEvent.click(button('Review changes'));

    expect(summary()).toBe('1 changed · 2 unchanged');
    expect(screen.getByRole('listitem').textContent).toContain('5:00 / 6:00 / 7:00 · grace 0:30 → 5:00 / 6:00 / 7:00 · grace 0:45');
  });

  it('goes back to the text as it was', () => {
    const { options } = setup();
    type('Standard Speech: 4–6 min\n');
    fireEvent.click(button('Review changes'));
    fireEvent.click(button('Back'));

    expect(box().value).toBe('Standard Speech: 4–6 min\n');
    expect(options.onApply).not.toHaveBeenCalled();
  });

  it('puts Cancel first in the sheet', () => {
    setup({}, 'sheet');
    const labels = screen.getAllByRole('button').map((each) => each.textContent);
    expect(labels.indexOf('Cancel')).toBeLessThan(labels.indexOf('Review changes'));
  });
});

describe('lines with problems', () => {
  it('points at a line whose times are wrong, and holds the review until it is fixed (AC-5)', () => {
    const { options } = setup();
    type(PREFILL.replace('Grammarian: 1:00 / 1:30 / 2:00', 'Grammarian: 2:00 / 1:00 / 3:00'));

    expect(status()).toBe('Fix the highlighted lines to go on.');
    const problems = screen.getByRole('list', { name: 'Lines to fix' });
    const line = within(problems).getByRole('listitem');
    expect(line.getAttribute('data-line')).toBe('3');
    expect(line.textContent).toBe('Line 3: Grammarian: 2:00 / 1:00 / 3:00Yellow must be after green.');
    expect(box().getAttribute('aria-invalid')).toBe('true');
    expect(button('Review changes').disabled).toBe(true);
    fireEvent.click(button('Review changes'));
    expect(options.diff).not.toHaveBeenCalled();

    type(PREFILL);
    expect(status()).toBe('3 roles in the format.');
    expect(screen.queryByTestId('roles-bulk-problems')).toBeNull();
    expect(button('Review changes').disabled).toBe(false);
  });

  it('points at a second line for the same role, however it is written', () => {
    setup();
    type(`${PREFILL}grammarian: 2:00 / 2:30 / 3:00\n`);

    expect(screen.getByTestId('roles-bulk-problems').textContent).toContain('Line 4: grammarian: 2:00 / 2:30 / 3:00grammarian is already on line 3.');
    expect(button('Review changes').disabled).toBe(true);
  });

  it('points at the lines not in the format when most are, with the example (AC-6)', () => {
    setup();
    type(`${PREFILL}Timer: two minutes or so\n`);

    expect(status()).toBe('Some lines are not in the format.');
    const line = screen.getByTestId('roles-bulk-problems').querySelector('[data-line="4"]');
    expect(line.textContent).toBe('Line 4: Timer: two minutes or soNot in the format. Write it like: Ah Counter: 1:00 / 1:30 / 2:00');
    expect(screen.queryByTestId('roles-bulk-unrecognised')).toBeNull();
    // The whole text can still go to the AI.
    expect(button('Read with AI').disabled).toBe(false);
  });

  it('applies nothing with a line dropped when there is no AI to read it', () => {
    const { options } = setup({ ai: 'locked' });
    type(`${PREFILL}Timer: two minutes or so\n`);

    expect(screen.queryByRole('button', { name: 'Read with AI' })).toBeNull();
    expect(button('Review changes').disabled).toBe(true);
    fireEvent.click(button('Review changes'));
    expect(options.diff).not.toHaveBeenCalled();
    expect(options.onUpgrade).not.toHaveBeenCalled();
  });
});

describe('a text in no known format', () => {
  it.each([
    ['usable', 'Recommended: AI reads it for you.', 'Read with AI', false],
    ['locked', 'With Pro, AI reads a meeting guide, agenda or timing card. See Pro', 'Review changes', true],
    ['hidden', '', 'Review changes', true],
  ])('says so and shows the format, with what the AI can do (AI %s, AC-16, AC-17)', (ai, aiLine, main, disabled) => {
    setup({ ai, text: PROSE });

    expect(status()).toBe("We don't recognise this format.");
    expect(screen.getByTestId('roles-bulk-unrecognised').textContent).toBe(
      "We don't recognise this format. Write one role per line, like:Ah Counter: 1:00 / 1:30 / 2:00" + aiLine
    );
    expect(screen.queryByTestId('roles-bulk-problems')).toBeNull();
    expect(button(main).disabled).toBe(disabled);
  });

  it('opens the upgrade from See Pro on a free plan', () => {
    const { options } = setup({ ai: 'locked', text: PROSE });
    fireEvent.click(button('See Pro'));
    expect(options.onUpgrade).toHaveBeenCalledTimes(1);
    expect(options.readWithAi).not.toHaveBeenCalled();
  });
});

describe('the AI read', () => {
  const readProse = async (over) => {
    const result = setup({ text: PROSE, ...over });
    fireEvent.click(button('Read with AI'));
    await screen.findByTestId('roles-bulk-review');
    return result;
  };

  it('reviews what the AI found as additions and changes only (AC-8, AC-9)', async () => {
    const { options } = await readProse();

    expect(options.readWithAi).toHaveBeenCalledWith({ text: PROSE });
    expect(options.diff).toHaveBeenLastCalledWith(
      [
        { name: 'Ah Counter', green: 60, yellow: 90, red: 120, graceAfterRed: null },
        { name: 'Timer', green: null, yellow: null, red: null, graceAfterRed: null },
        { name: 'standard speech', green: 240, yellow: 300, red: 360, graceAfterRed: null },
        { name: 'Grammarian', green: null, yellow: null, red: null, graceAfterRed: null },
      ],
      { source: 'ai' }
    );
    // The Grammarian, named with no time, stays as it is; nothing the AI left out is removed.
    expect(summary()).toBe('2 added · 1 changed · 2 unchanged');
    expect(screen.queryByRole('list', { name: 'Removed' })).toBeNull();

    const [ahCounter, timer] = within(screen.getByRole('list', { name: 'Added' })).getAllByRole('listitem');
    expect(ahCounter.getAttribute('data-check-times')).toBeNull();
    expect(timer.getAttribute('data-check-times')).toBe('true');
    expect(timer.textContent).toContain('0:30 / 0:45 / 1:00 · grace 0:15');
    expect(timer.textContent).toContain('Check the times');
    // The existing spelling, not the AI's.
    expect(checkbox('Change Standard Speech').checked).toBe(true);
    expect(screen.queryByText(/Read from a picture/)).toBeNull();
    expect(readCalls(options.track)).toEqual([{ via: 'ai', input: 'text', provider: 'workers-ai', outcome: 'ok', rows: 4 }]);

    fireEvent.click(button('Apply 3 changes'));
    const applied = options.onApply.mock.calls[0][0];
    expect(applied.added.map((row) => [row.name, row.checkTimes])).toEqual([
      ['Ah Counter', false],
      ['Timer', true],
    ]);
    expect(applied.changed.map((row) => row.name)).toEqual(['Standard Speech']);
    expect(applied.removed).toEqual([]);
  });

  it('offers the AI read for a text in the format too', async () => {
    const { options } = setup();
    fireEvent.click(button('Read it with AI'));
    await screen.findByTestId('roles-bulk-review');
    expect(options.readWithAi).toHaveBeenCalledWith({ text: PREFILL });
  });

  it.each(['locked', 'hidden'])('offers no AI read for a text in the format when AI is %s', (ai) => {
    setup({ ai });
    expect(screen.queryByRole('button', { name: 'Read it with AI' })).toBeNull();
  });

  it('shows the read in progress and keeps the text when it fails (AC-13)', async () => {
    let answer;
    const readWithAi = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    const { options } = setup({ text: PROSE, readWithAi });
    fireEvent.click(button('Read with AI'));

    expect(status()).toBe('Reading your text…');
    expect(box().disabled).toBe(true);
    expect(button('Upload a photo or file').disabled).toBe(true);
    expect(screen.queryByTestId('roles-bulk-unrecognised')).toBeNull();

    await act(async () =>
      answer({ ok: false, reason: 'daily_limit', input: 'text', message: "You've used today's AI reads. Try again tomorrow." })
    );

    expect(screen.getByRole('alert').textContent).toBe("You've used today's AI reads. Try again tomorrow.");
    expect(box().disabled).toBe(false);
    expect(box().value).toBe(PROSE);
    expect(options.onApply).not.toHaveBeenCalled();
    expect(readCalls(options.track)).toEqual([{ via: 'ai', input: 'text', provider: null, outcome: 'daily_limit', rows: 0 }]);
  });

  it('says nothing was found when an answer holds no roles', async () => {
    setup({ text: PROSE, readWithAi: vi.fn(async () => ({ ok: true, via: 'ai', roles: [], provider: 'workers-ai', input: 'text' })) });
    fireEvent.click(button('Read with AI'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('No roles were found in that.'));
    expect(box().value).toBe(PROSE);
  });

  it('comes back to the text if the read itself throws', async () => {
    setup({ text: PROSE, readWithAi: vi.fn(async () => { throw new Error('boom'); }) });
    fireEvent.click(button('Read with AI'));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('That could not be read.'));
    expect(box().disabled).toBe(false);
    expect(box().value).toBe(PROSE);
  });

  it('drops a read that answers after the dialog was cancelled', async () => {
    let answer;
    const readWithAi = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    const { options } = setup({ text: PROSE, readWithAi });
    fireEvent.click(button('Read with AI'));

    fireEvent.click(button('Cancel'));
    await act(async () => answer(AI_READ));

    expect(screen.queryByTestId('roles-bulk-review')).toBeNull();
    expect(box().value).toBe('');
    expect(options.diff).not.toHaveBeenCalled();
    expect(readCalls(options.track)).toEqual([]);
  });

  it('drops a read that answers after the dialog was opened again', async () => {
    let answer;
    const readWithAi = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    const { flow } = setup({ text: PROSE, readWithAi });
    fireEvent.click(button('Read with AI'));

    act(() => flow().start(PREFILL));
    await act(async () => answer(AI_READ));

    expect(flow().phase).toBe('edit');
    expect(box().value).toBe(PREFILL);
    expect(screen.queryByTestId('roles-bulk-review')).toBeNull();
  });
});

describe('a picture or a file', () => {
  it('puts a document already in the format in the box and reviews it with no AI (AC-10)', async () => {
    const text = `${PREFILL}Ah Counter: 1:00 / 1:30 / 2:00\n`;
    const readWithAi = vi.fn(async () => ({ ok: true, via: 'format', text, provider: null, input: 'document' }));
    const { options } = setup({ readWithAi });
    const file = pdf();
    fireEvent.change(screen.getByTestId('roles-file-input'), { target: { files: [file] } });

    expect(status()).toBe('Reading roles.pdf…');
    await screen.findByTestId('roles-bulk-review');
    expect(options.readWithAi).toHaveBeenCalledWith({ file });
    expect(options.diff).toHaveBeenLastCalledWith(expect.any(Array), { source: 'format' });
    expect(summary()).toBe('1 added · 3 unchanged');
    expect(readCalls(options.track)).toEqual([{ via: 'format', input: 'document', provider: null, outcome: 'ok', rows: 4 }]);

    fireEvent.click(button('Back'));
    expect(box().value).toBe(text);
  });

  it('leaves a document in the format with a problem in the box, pointing at the line', async () => {
    const text = 'Ah Counter: 2:00 / 1:00 / 3:00\n';
    setup({ readWithAi: vi.fn(async () => ({ ok: true, via: 'format', text, provider: null, input: 'file' })) });
    fireEvent.change(screen.getByTestId('roles-file-input'), { target: { files: [pdf()] } });

    await waitFor(() => expect(box().value).toBe(text));
    expect(screen.queryByTestId('roles-bulk-review')).toBeNull();
    expect(status()).toBe('Fix the highlighted lines to go on.');
    expect(screen.getByTestId('roles-bulk-problems').textContent).toContain('Yellow must be after green.');
  });

  it('reads a screenshot pasted into the box, and says to check each one', async () => {
    const readWithAi = vi.fn(async () => ({ ...AI_READ, input: 'image' }));
    const { options } = setup({ readWithAi });
    const file = photo();
    fireEvent.paste(box(), { clipboardData: { files: [file], getData: () => '' } });

    expect(await screen.findByText('Read from a picture: check each one.')).toBeTruthy();
    expect(options.readWithAi).toHaveBeenCalledWith({ file });
    expect(readCalls(options.track)[0]).toMatchObject({ via: 'ai', input: 'image' });
  });

  it('pastes the text when the clipboard holds text and a picture of it (a spreadsheet does)', () => {
    const { options } = setup();
    fireEvent.paste(box(), { clipboardData: { files: [photo()], getData: () => 'Ah Counter\t1–2 min' } });
    expect(options.readWithAi).not.toHaveBeenCalled();
  });

  it('reads a file dropped on the dialog', async () => {
    const { options, view } = setup();
    const file = pdf();
    fireEvent.drop(view.container.firstChild, { dataTransfer: { files: [file] } });

    await waitFor(() => expect(options.readWithAi).toHaveBeenCalledWith({ file }));
  });

  it('sends a free plan to the upgrade instead, for the button, a pasted picture and a drop (AC-16)', () => {
    const { options, view } = setup({ ai: 'locked' });
    const input = screen.getByTestId('roles-file-input');
    const opened = vi.spyOn(input, 'click');

    fireEvent.click(button('Upload a photo or file (Pro)'));
    fireEvent.paste(box(), { clipboardData: { files: [photo()], getData: () => '' } });
    fireEvent.drop(view.container.firstChild, { dataTransfer: { files: [pdf()] } });

    expect(options.onUpgrade).toHaveBeenCalledTimes(3);
    expect(opened).not.toHaveBeenCalled();
    expect(options.readWithAi).not.toHaveBeenCalled();
  });

  it('shows and takes none of it while the AI read is not released, and the format still works (AC-17)', () => {
    const { options, view } = setup({ ai: 'hidden' });

    expect(screen.queryByRole('button', { name: /Upload a photo or file/ })).toBeNull();
    expect(screen.queryByTestId('roles-file-input')).toBeNull();
    expect(screen.getByText(/One role per line/).textContent).toContain('Edit it or paste over it. Nothing changes');
    fireEvent.paste(box(), { clipboardData: { files: [photo()], getData: () => '' } });
    fireEvent.drop(view.container.firstChild, { dataTransfer: { files: [pdf()] } });
    expect(options.readWithAi).not.toHaveBeenCalled();
    expect(options.onUpgrade).not.toHaveBeenCalled();

    type('Standard Speech: 4–6 min\nTable Topics Speech: 1–2 min\nGrammarian: 1:00 / 1:30 / 2:00\n');
    fireEvent.click(button('Review changes'));
    expect(summary()).toBe('1 changed · 2 unchanged');
  });
});

describe('analytics', () => {
  it('sends counts and kinds, never a role name', async () => {
    const { options } = setup();
    type('Standard Speech: 4–6 min\nAh Counter: 1-2 min\n');
    fireEvent.click(button('Review changes'));
    fireEvent.click(button('Apply 2 changes'));

    cleanup();
    const again = setup({ text: PROSE, track: options.track });
    fireEvent.click(button('Read with AI'));
    await screen.findByTestId('roles-bulk-review');
    fireEvent.click(button('Apply 3 changes'));
    expect(again.options.onApply).toHaveBeenCalledTimes(1);

    const events = options.track.mock.calls.map(([event]) => event);
    expect(events).toEqual(['roles_bulk_edit_read', 'roles_bulk_edit_applied', 'roles_bulk_edit_read', 'roles_bulk_edit_applied']);
    const sent = JSON.stringify(options.track.mock.calls).toLowerCase();
    for (const name of NAMES) expect(sent).not.toContain(name.toLowerCase());
    expect(sent).not.toContain('minute');
  });
});
