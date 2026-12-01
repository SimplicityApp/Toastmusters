import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AgendaImportPanel, { useAgendaImport } from './AgendaImport.jsx';

/**
 * The import dialog's steps and what it draws for each, with everything it is
 * handed stubbed. What a paste becomes in each app's agenda is tested there
 * (AgendaTab.test.jsx in both apps, AgendaReport.test.jsx for design B).
 */

afterEach(cleanup);

// "(…)" lines are the simple format, a line starting EASY is EasySpeak, the rest is unknown.
// NOBODY is a format that claims the text and reads no one from it.
const match = (text) => {
  if (text.startsWith('NOBODY')) return { format: 'easyspeak', count: 0, needsRole: 0 };
  if (text.startsWith('EASY')) return { format: 'easyspeak', count: 2, needsRole: 0 };
  const lines = text.split('\n').filter((line) => line.includes('('));
  return lines.length ? { format: 'simple', count: lines.length, needsRole: 0 } : { format: null, count: 0, needsRole: 0 };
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

describe('a text a format reads', () => {
  it('says what it found and adds it with the main button', () => {
    const { options } = setup();
    type('Ana (Ice Breaker)\nBen (Standard Speech)');

    expect(status()).toBe('Found 2 speakers, one per line.');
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

  it('says how many rows of an EasySpeak agenda need a role, in the words it uses for the other format', () => {
    // The user removed built-in roles: some rows land on no role of theirs.
    const { view } = setup({ match: () => ({ format: 'easyspeak', count: 9, needsRole: 6 }) });
    type('EASY speak page');
    expect(status()).toBe('EasySpeak agenda: 9 speakers found. 6 need a role: you pick it after import.');
    view.unmount();

    setup({ match: () => ({ format: 'easyspeak', count: 2, needsRole: 1 }) });
    type('EASY speak page');
    expect(status()).toBe('EasySpeak agenda: 2 speakers found. 1 needs a role: you pick it after import.');
  });

  it('names the main button after the count in the sheet, with Cancel first', () => {
    setup({}, 'sheet');
    expect(status()).toBe('Nothing found yet.');
    type('EASY speak page');

    expect(status()).toBe('EasySpeak agenda: 2 speakers found.');
    const buttons = screen.getAllByRole('button').map((button) => button.textContent);
    expect(buttons.indexOf('Cancel')).toBeLessThan(buttons.indexOf('Add 2 speakers'));
  });
});

describe('a text no format reads', () => {
  it('turns the main button into the AI read for a plan that has it', async () => {
    const { options } = setup();
    type('7:05 Speech by John Smith');

    expect(status()).toBe("We don't recognise this format.");
    fireEvent.click(screen.getByRole('button', { name: 'Read with AI' }));

    expect(options.read).toHaveBeenCalledWith({ text: '7:05 Speech by John Smith' });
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

  it('adds each line as a speaker when asked', () => {
    const { options } = setup({ ai: 'hidden' });
    type('7:05 Speech by John Smith');

    expect(screen.getByRole('button', { name: 'Import' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Add each line as a speaker' }));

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
    ['locked', 'See Pro'],
  ])('is not a dead end when a format claims the text and reads nobody (AI %s)', (ai, wayOut) => {
    const { options } = setup({ ai });
    type('NOBODY to time here');

    // Nothing to import, so the same ways out as for a text no format knows.
    expect(screen.getByTestId('agenda-import-unrecognised')).toBeTruthy();
    expect(screen.getByRole('button', { name: wayOut })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Read it with AI' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add each line as a speaker' }));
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
    const { options } = setup({ read: vi.fn(async () => ({ ok: true, items: ITEMS, via: 'easyspeak', provider: null })) });
    const file = pdf();
    fireEvent.change(screen.getByTestId('agenda-file-input'), { target: { files: [file] } });

    expect(status()).toBe('Reading agenda.pdf…');
    expect(await screen.findByText(/Found 2 speakers in agenda\.pdf/)).toBeTruthy();
    expect(options.read).toHaveBeenCalledWith({ file });
    // A document read by a format is not a picture: no caution.
    expect(screen.queryByText(/Read from a picture/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Add 2 speakers' }));
    expect(options.importItems).toHaveBeenCalledWith(ITEMS, { via: 'easyspeak', source: 'file', provider: null });
  });

  it('offers the AI\'s reading of a file a format read, and sends the same file for it', async () => {
    const byFormat = { ok: true, items: ITEMS.slice(0, 1), via: 'easyspeak', provider: null };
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

  it('offers the upgrade for a text no format reads on a free plan', () => {
    const { options } = setup({ ai: 'locked' });
    type('7:05 Speech by John Smith');

    expect(screen.queryByRole('button', { name: 'Read with AI' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'See Pro' }));
    expect(options.onUpgrade).toHaveBeenCalledTimes(1);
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
