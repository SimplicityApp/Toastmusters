import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AgendaImportPanel, { useAgendaImport } from './AgendaImport.jsx';

/**
 * The import dialog's steps and what it draws for each, with everything it is
 * handed stubbed. What a paste becomes in each app's agenda is tested there
 * (AgendaTab.test.jsx in both apps, AgendaReport.test.jsx for design B).
 */

afterEach(cleanup);

// The reader, stubbed: it reads one speaker from each line with a "(…)" and two from a text
// starting TABLE; the rest it cannot tell the rows of. NOBODY is a text it can read, with
// nobody to time in it: its two rows are for roles the timer does not time.
const match = (text) => {
  if (text.startsWith('NOBODY')) return { recognised: true, count: 0, needsRole: 0, leftOut: 2 };
  if (text.startsWith('TABLE')) return { recognised: true, count: 2, needsRole: 0, leftOut: 0 };
  const lines = text.split('\n').filter((line) => line.includes('('));
  return { recognised: lines.length > 0, count: lines.length, needsRole: 0, leftOut: 0 };
};

const ITEMS = [
  { name: 'John Smith', role: 'Standard Speech', roleText: 'Speech 1' },
  { name: 'Raj Patel', role: null, roleText: 'Word of the day' },
];

function setup(over = {}, variant = 'modal') {
  const options = {
    match,
    importText: vi.fn(() => ({ count: 2, needsRole: 0 })),
    importLines: vi.fn(() => ({ count: 3, needsRole: 3 })),
    importItems: vi.fn((items) => ({ count: items.length, needsRole: 1 })),
    read: vi.fn(async () => ({ ok: true, items: ITEMS, via: 'ai', provider: 'workers-ai' })),
    itemNeedsRole: (item) => !item.role,
    ai: 'usable',
    notify: vi.fn(),
    onUpgrade: vi.fn(),
    onDone: vi.fn(),
    ...over,
  };
  let flow;
  function Harness() {
    flow = useAgendaImport(options);
    return <AgendaImportPanel flow={flow} variant={variant} accept=".pdf,image/*" onCancel={() => flow.reset()} />;
  }
  const view = render(<Harness />);
  return { options, view, flow: () => flow };
}

const box = () => screen.getByRole('textbox', { name: 'Agenda text' });
const type = (text) => fireEvent.change(box(), { target: { value: text } });
const status = () => screen.getByRole('status').textContent;
const photo = () => new File(['jpeg'], 'IMG_0042.jpg', { type: 'image/jpeg' });
const pdf = () => new File(['%PDF'], 'agenda.pdf', { type: 'application/pdf' });
/** The text a control is described by (aria-describedby), as a screen reader reads it after the name. */
const described = (element) => document.getElementById(element.getAttribute('aria-describedby'))?.textContent;

describe('a text the reader can read', () => {
  it('says what it found and adds it with the main button', () => {
    const { options } = setup();
    type('Ana (Ice Breaker)\nBen (Standard Speech)');

    expect(status()).toBe('Found 2 speakers.');
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    expect(options.importText).toHaveBeenCalledWith('Ana (Ice Breaker)\nBen (Standard Speech)');
    expect(options.notify).toHaveBeenCalledWith('Imported 2 speaker(s)', 'success');
    expect(options.onDone).toHaveBeenCalledTimes(1);
    expect(options.read).not.toHaveBeenCalled();
  });

  it('warns in the toast when rows still need a role', () => {
    const { options } = setup({ importText: vi.fn(() => ({ count: 3, needsRole: 1 })) });
    type('Ana (Ice Breaker)');
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(options.notify).toHaveBeenCalledWith('Imported 3 speaker(s). 1 needs a role', 'warning');
  });

  it('says how many rows need a role, in the same words whatever way the agenda is laid out', () => {
    // A row is matched by the name of its role: some rows land on no role of the user's.
    const { view } = setup({ match: () => ({ recognised: true, count: 9, needsRole: 6, leftOut: 0 }) });
    type('TABLE of roles');
    expect(status()).toBe('Found 9 speakers. 6 need a role: you pick it after import.');
    view.unmount();

    setup({ match: () => ({ recognised: true, count: 2, needsRole: 1, leftOut: 0 }) });
    type('TABLE of roles');
    expect(status()).toBe('Found 2 speakers. 1 needs a role: you pick it after import.');
  });

  it('says how many rows it left out because the timer does not time their role', () => {
    const { view } = setup({ match: () => ({ recognised: true, count: 9, needsRole: 9, leftOut: 5 }) });
    type('TABLE of roles');
    expect(status()).toBe('Found 9 speakers. 9 need a role: you pick it after import. 5 left out: the timer does not time those roles.');
    view.unmount();

    setup({ match: () => ({ recognised: true, count: 3, needsRole: 0, leftOut: 1 }) });
    type('TABLE of roles');
    expect(status()).toBe('Found 3 speakers. 1 left out: the timer does not time that role.');
  });

  it('says how many lines it did not use, and offers to add every line as it is instead', () => {
    const { options, view } = setup({ match: () => ({ recognised: true, count: 3, needsRole: 0, leftOut: 0, unused: 1 }) });
    type('TABLE of roles\nAna (Ice Breaker)\n\nnotes');
    expect(status()).toBe('Found 3 speakers. 1 line not used.');
    // Blank lines make no speaker, so they are not counted.
    fireEvent.click(screen.getByRole('button', { name: 'Add all 3 lines as they are instead' }));
    expect(options.importLines).toHaveBeenCalledWith('TABLE of roles\nAna (Ice Breaker)\n\nnotes');
    expect(options.importText).not.toHaveBeenCalled();
    view.unmount();

    setup({ match: () => ({ recognised: true, count: 2, needsRole: 1, leftOut: 1, unused: 4 }) });
    type('TABLE of roles');
    expect(status()).toBe('Found 2 speakers. 1 needs a role: you pick it after import. 1 left out: the timer does not time that role. 4 lines not used.');
  });

  it('offers every line as it is only when it found something to offer it for', () => {
    setup();
    type('TABLE of roles');
    expect(screen.queryByRole('button', { name: /as (it is|they are)/ })).toBeNull();
  });

  it('names the main button after the count in the sheet, with Cancel first', () => {
    setup({}, 'sheet');
    expect(status()).toBe('Nothing found yet.');
    type('TABLE of roles');

    expect(status()).toBe('Found 2 speakers.');
    const buttons = screen.getAllByRole('button').map((button) => button.textContent);
    expect(buttons.indexOf('Cancel')).toBeLessThan(buttons.indexOf('Add 2 speakers'));
  });
});

describe('a text the reader cannot read', () => {
  it('offers two ways side by side, each saying what it adds, and leaves the main button for a text it can read', async () => {
    const { options } = setup();
    type('Club news\n7:05 Speech by John Smith\n\n7:12 Evaluation by Ana');

    expect(status()).toBe("We don't recognise this format.");
    const choices = screen.getByTestId('agenda-import-unrecognised');
    expect(choices.textContent).toContain('Two ways to add it:');
    const ai = screen.getByRole('button', { name: 'Read with AI' });
    const lines = screen.getByRole('button', { name: 'Add all 3 lines as they are' });
    expect(described(ai)).toBe(
      'Picks out each speaker and their role, and leaves out headings, times and notes. You check the list before anything is added.'
    );
    expect(described(lines)).toBe(
      'Each line becomes one speaker, word for word: headings and times too. You pick the roles in the agenda.'
    );
    // One button per name: the choices are the way on, the main button waits for a text the reader can read.
    expect(screen.getByRole('button', { name: 'Import' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(options.read).not.toHaveBeenCalled();

    fireEvent.click(ai);

    expect(options.read).toHaveBeenCalledWith({ text: 'Club news\n7:05 Speech by John Smith\n\n7:12 Evaluation by Ana' });
    expect(await screen.findByRole('list', { name: 'Speakers found' })).toBeTruthy();
    expect(options.importItems).not.toHaveBeenCalled();
  });

  it('shows the read in progress and holds the controls until it answers', async () => {
    let answer;
    const read = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    setup({ read });
    type('7:05 Speech by John Smith');
    fireEvent.click(screen.getByRole('button', { name: 'Read with AI' }));

    expect(status()).toBe('Reading your agenda…');
    expect(box().disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Upload a photo or file' }).disabled).toBe(true);
    expect(screen.queryByTestId('agenda-import-unrecognised')).toBeNull();

    await act(async () => answer({ ok: false, reason: 'unavailable', message: 'The AI reader is not available right now.' }));

    expect(screen.getByRole('alert').textContent).toBe('The AI reader is not available right now.');
    expect(box().disabled).toBe(false);
    expect(box().value).toBe('7:05 Speech by John Smith');
  });

  it('comes back to the text if the read itself throws', async () => {
    setup({ read: vi.fn(async () => { throw new Error('boom'); }) });
    type('7:05 Speech by John Smith');
    fireEvent.click(screen.getByRole('button', { name: 'Read with AI' }));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('That could not be read.'));
    expect(box().disabled).toBe(false);
    expect(box().value).toBe('7:05 Speech by John Smith');
  });

  it('drops a read that answers after the dialog was cancelled', async () => {
    let answer;
    const read = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    const { options } = setup({ read });
    type('7:05 Speech by John Smith');
    fireEvent.click(screen.getByRole('button', { name: 'Read with AI' }));

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => answer({ ok: true, items: ITEMS, via: 'ai', provider: 'workers-ai' }));

    expect(screen.queryByRole('list', { name: 'Speakers found' })).toBeNull();
    expect(box().value).toBe('');
    expect(options.importItems).not.toHaveBeenCalled();
  });

  it('adds each line as it is when asked, and says how to have the roles read when there is no AI', () => {
    const { options } = setup({ ai: 'hidden' });
    type('7:05 Speech by John Smith');

    expect(screen.getByRole('button', { name: 'Import' }).disabled).toBe(true);
    expect(screen.getByTestId('agenda-import-unrecognised').textContent).toContain('You can still add it:');
    expect(screen.queryByRole('button', { name: /Read with AI/ })).toBeNull();
    expect(screen.getByTestId('agenda-import-unrecognised').textContent).toContain('one speaker per line, like “Sarah Chen (Ice Breaker)”');
    fireEvent.click(screen.getByRole('button', { name: 'Add the line as it is' }));

    expect(options.importLines).toHaveBeenCalledWith('7:05 Speech by John Smith');
    expect(options.notify).toHaveBeenCalledWith('Imported 3 speaker(s). 3 need a role', 'warning');
  });

  it('says why when the Worker answers that the plan has no AI import, and opens nothing by itself', async () => {
    const read = vi.fn(async () => ({ ok: false, reason: 'upgrade_required', message: 'AI import is a Pro feature.' }));
    const { options } = setup({ read });
    type('7:05 Speech by John Smith');
    fireEvent.click(screen.getByRole('button', { name: 'Read with AI' }));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('AI import is a Pro feature.'));
    // The upgrade is the user's click to make: on the web it means leaving the timer.
    expect(options.onUpgrade).not.toHaveBeenCalled();
    expect(box().value).toBe('7:05 Speech by John Smith');
  });

  it.each([
    ['usable', 'Read with AI'],
    ['locked', 'Read with AI (Pro)'],
  ])('is not a dead end when the text reads, with nobody to time in it (AI %s)', (ai, wayOut) => {
    const { options } = setup({ ai });
    type('NOBODY to time here');

    expect(status()).toBe('Nobody to time here. 2 left out: the timer does not time those roles.');
    // Nothing to import, so the same ways out as for a text the reader cannot read.
    expect(screen.getByTestId('agenda-import-unrecognised')).toBeTruthy();
    expect(screen.getByRole('button', { name: wayOut })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Read it with AI' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add the line as it is' }));
    expect(options.importLines).toHaveBeenCalledWith('NOBODY to time here');
    expect(options.importText).not.toHaveBeenCalled();
  });
});

describe('the review list', () => {
  const toReview = async (over) => {
    const result = setup(over);
    type('7:05 Speech by John Smith');
    fireEvent.click(screen.getByRole('button', { name: 'Read with AI' }));
    await screen.findByRole('list', { name: 'Speakers found' });
    return result;
  };

  it('marks a row with no usable role, and adds the rows as read on confirm', async () => {
    const { options } = await toReview();

    const rows = screen.getAllByRole('listitem');
    expect(rows.map((row) => row.getAttribute('data-needs-role'))).toEqual([null, 'true']);
    expect(rows[1].textContent).toContain('Word of the day: you pick the role after adding');

    fireEvent.click(screen.getByRole('button', { name: 'Add 2 speakers' }));

    expect(options.importItems).toHaveBeenCalledWith(ITEMS, { via: 'ai', source: 'paste', provider: 'workers-ai' });
    expect(options.notify).toHaveBeenCalledWith('Imported 2 speaker(s). 1 needs a role', 'warning');
    expect(options.onDone).toHaveBeenCalledTimes(1);
  });

  it('shows the slot beside the role, and never the word "null" for a row with none', async () => {
    const items = [
      { name: 'Priya Sharma', role: 'Short Roles', roleText: 'Grammarian' },
      { name: 'Ana', role: null, roleText: 'Custom' },
      { name: 'Ben', role: 'Ice Breaker', roleText: 'Ice Breaker' },
    ];
    // An app that (wrongly) says the row with no role needs none must still get a sane line.
    await toReview({ read: vi.fn(async () => ({ ok: true, items, via: 'ai', provider: 'workers-ai' })), itemNeedsRole: () => false });

    const lines = screen.getAllByRole('listitem').map((row) => row.textContent);
    expect(lines[0]).toContain('Short Roles · Grammarian');
    expect(lines[1]).toContain('Custom');
    expect(lines[2]).toContain('Ice Breaker');
    expect(lines.join(' ')).not.toContain('null');
    expect(lines[2]).not.toContain('·');
  });

  it('leaves rows out, and has nothing to add once all are out', async () => {
    const { options } = await toReview();

    fireEvent.click(screen.getByRole('button', { name: 'Leave out John Smith' }));
    fireEvent.click(screen.getByRole('button', { name: 'Leave out Raj Patel' }));

    expect(screen.getByRole('button', { name: 'Add speakers' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(box().value).toBe('7:05 Speech by John Smith');
    expect(options.importItems).not.toHaveBeenCalled();
  });
});

describe('a picture or a file', () => {
  it('reads an uploaded document and names it in the list', async () => {
    const { options } = setup({ read: vi.fn(async () => ({ ok: true, items: ITEMS, via: 'reader', provider: null })) });
    const file = pdf();
    fireEvent.change(screen.getByTestId('agenda-file-input'), { target: { files: [file] } });

    expect(status()).toBe('Reading agenda.pdf…');
    expect(await screen.findByText(/Found 2 speakers in agenda\.pdf/)).toBeTruthy();
    expect(options.read).toHaveBeenCalledWith({ file });
    // A document the reader read is not a picture: no caution.
    expect(screen.queryByText(/Read from a picture/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Add 2 speakers' }));
    expect(options.importItems).toHaveBeenCalledWith(ITEMS, { via: 'reader', source: 'file', provider: null });
  });

  it('offers the AI\'s reading of a file the reader read, and sends the same file for it', async () => {
    const byFormat = { ok: true, items: ITEMS.slice(0, 1), via: 'reader', provider: null };
    const byAi = { ok: true, items: ITEMS, via: 'ai', provider: 'workers-ai' };
    const read = vi.fn(async (input) => (input.forceAi ? byAi : byFormat));
    const { options } = setup({ read });
    const file = pdf();
    fireEvent.change(screen.getByTestId('agenda-file-input'), { target: { files: [file] } });
    expect(await screen.findByText(/Found 1 speaker in agenda\.pdf/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Read it with AI' }));

    expect(await screen.findByText(/AI found 2 speakers in agenda\.pdf/)).toBeTruthy();
    expect(read).toHaveBeenLastCalledWith({ file, forceAi: true });
    // The AI's own list has no "read it with AI" under it.
    expect(screen.queryByRole('button', { name: 'Read it with AI' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 speakers' }));
    expect(options.importItems).toHaveBeenCalledWith(ITEMS, { via: 'ai', source: 'file', provider: 'workers-ai' });
  });

  it('reads a screenshot pasted into the box as a photo, and says to check the rows', async () => {
    const { options } = setup();
    const file = photo();
    fireEvent.paste(box(), { clipboardData: { files: [file], getData: () => '' } });

    expect(await screen.findByText(/Read from a picture: check that each name sits beside the right role/)).toBeTruthy();
    expect(options.read).toHaveBeenCalledWith({ file });
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 speakers' }));
    expect(options.importItems).toHaveBeenCalledWith(ITEMS, { via: 'ai', source: 'photo', provider: 'workers-ai' });
  });

  it('pastes the text when the clipboard holds text and a picture of it (a spreadsheet does)', () => {
    const { options } = setup();
    fireEvent.paste(box(), { clipboardData: { files: [photo()], getData: () => 'Ana\tIce Breaker' } });
    expect(options.read).not.toHaveBeenCalled();
  });

  it('reads a file dropped on the dialog', async () => {
    const { options, view } = setup();
    const file = pdf();
    fireEvent.drop(view.container.firstChild, { dataTransfer: { files: [file] } });

    await waitFor(() => expect(options.read).toHaveBeenCalledWith({ file }));
  });

  it('sends a free plan to the upgrade instead, for the button, a pasted picture and a drop', () => {
    const { options, view } = setup({ ai: 'locked' });
    const input = screen.getByTestId('agenda-file-input');
    const opened = vi.spyOn(input, 'click');

    fireEvent.click(screen.getByRole('button', { name: 'Upload a photo or file (Pro)' }));
    fireEvent.paste(box(), { clipboardData: { files: [photo()], getData: () => '' } });
    fireEvent.drop(view.container.firstChild, { dataTransfer: { files: [pdf()] } });

    expect(options.onUpgrade).toHaveBeenCalledTimes(3);
    expect(opened).not.toHaveBeenCalled();
    expect(options.read).not.toHaveBeenCalled();
  });

  it('offers the AI read locked, opening the upgrade, for a text the reader cannot read on a free plan', () => {
    const { options } = setup({ ai: 'locked' });
    type('7:05 Speech by John Smith');

    expect(screen.queryByRole('button', { name: 'Read with AI' })).toBeNull();
    const locked = screen.getByRole('button', { name: 'Read with AI (Pro)' });
    expect(locked.textContent).toContain('PRO');
    fireEvent.click(locked);
    expect(options.onUpgrade).toHaveBeenCalledTimes(1);
    expect(options.read).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Add the line as it is' })).toBeTruthy();
  });

  it('shows and takes none of it while AI import is not released', () => {
    const { options, view } = setup({ ai: 'hidden' });

    expect(screen.queryByRole('button', { name: /Upload a photo or file/ })).toBeNull();
    expect(screen.queryByTestId('agenda-file-input')).toBeNull();
    fireEvent.paste(box(), { clipboardData: { files: [photo()], getData: () => '' } });
    fireEvent.drop(view.container.firstChild, { dataTransfer: { files: [pdf()] } });
    type('Ana (Ice Breaker)');

    expect(screen.queryByRole('button', { name: 'Read it with AI' })).toBeNull();
    expect(options.read).not.toHaveBeenCalled();
    expect(options.onUpgrade).not.toHaveBeenCalled();
  });
});
