import { useCallback } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import AgendaImportPanel, { useAgendaImport } from './AgendaImport.jsx';
import CreateRolesPanel, { CreateRolesOffer, useCreateRoles } from './CreateRolesPanel.jsx';
// Test only: the component imports nothing but React (README.md). The real
// reader, plan and checks make the stubs below behave as the apps' will.
import { readAgendaText } from '../shared/agendaReader.js';
import { agendaItemNeedsRole } from '../shared/roleNames.js';
import { checkRolesToCreate, rolesToCreate } from '../shared/agendaRoles.js';
import { ROLE_OPTIONS } from '../shared/timingRules.js';

/**
 * Create these roles (#241, AC-21 to AC-26): the panel on its own, and as a
 * step of the import dialog. What creating does to each app's roles and
 * agenda is tested there (AgendaTab.test.jsx in both apps).
 */

afterEach(cleanup);

const AGENDA = [
  'Sarah Chen (Standard Speech)',
  'Priya Sharma (Grammarian, 2-3 min)',
  'Jordan Blake (Ah Counter, 1-2 min)',
  'Li Wei (Word of the Day)',
  'Ana Costa (Ah Counter)',
].join('\n');

/** The apps' options, over a role list that grows as roles are created. */
function appOptions(roles = [...ROLE_OPTIONS], over = {}) {
  const created = [];
  return {
    roles,
    created,
    planRoles: (rows) => rolesToCreate(rows, roles),
    checkRoles: (rows) => checkRolesToCreate(rows, roles),
    createRoles: vi.fn(async (list) => {
      for (const role of list) {
        roles.push(role.name);
        created.push(role);
      }
      return list.map((role) => role.name);
    }),
    ...over,
  };
}

function setupImport(over = {}, variant = 'modal') {
  const app = appOptions(undefined, over.app);
  // As in the apps, the reader is a new function whenever the role list changes.
  const readWith = (text, { aliases } = {}) => {
    const { ok, items, leftOut, unused } = readAgendaText(text, app.roles, { aliases });
    const unmatched = items.filter((item) => agendaItemNeedsRole({ role: item.role ?? item.roleText }, app.roles));
    return { recognised: ok, count: items.length, needsRole: unmatched.length, leftOut, unused, unmatched };
  };
  const options = {
    importText: vi.fn(() => ({ count: 5, needsRole: 0 })),
    importLines: vi.fn(() => ({ count: 5, needsRole: 0 })),
    importItems: vi.fn((items) => ({ count: items.length, needsRole: 0 })),
    read: vi.fn(async () => ({
      ok: true,
      via: 'ai',
      provider: 'workers-ai',
      items: [
        { name: 'Sarah Chen', role: 'Standard Speech', roleText: 'Speech 1' },
        { name: 'Priya Sharma', role: null, roleText: 'Grammarian', slotLength: { min: 120, max: 180 } },
        { name: 'Jordan Blake', role: null, roleText: 'Ah Counter' },
      ],
    })),
    itemNeedsRole: (item) => !app.roles.includes(item.role),
    ai: 'usable',
    notify: vi.fn(),
    onUpgrade: vi.fn(),
    onDone: vi.fn(),
    planRoles: app.planRoles,
    checkRoles: app.checkRoles,
    createRoles: app.createRoles,
    ...over.options,
  };
  let flow;
  function Harness() {
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const match = useCallback((text, read) => readWith(text, read), [app.roles.length]);
    flow = useAgendaImport({ match, ...options });
    return <AgendaImportPanel flow={flow} variant={variant} accept=".pdf" onCancel={() => flow.reset()} />;
  }
  render(<Harness />);
  return { app, options, flow: () => flow };
}

const box = () => screen.getByRole('textbox', { name: 'Agenda text' });
const type = (text) => fireEvent.change(box(), { target: { value: text } });
const panel = () => screen.getByTestId('create-roles-panel');
const rows = () => screen.getAllByTestId('create-role-row');
const createButton = () => within(panel()).getByRole('button', { name: /^Create/ });

describe('the offer on the import dialog\'s edit step (AC-21)', () => {
  it('counts distinct role names the user lacks, not rows, and lists them', () => {
    setupImport();
    type(AGENDA);
    const offer = screen.getByTestId('create-roles-offer');
    expect(offer.textContent).toContain("3 roles aren't in your list: Grammarian, Ah Counter, Word of the Day.");
    expect(within(offer).getByRole('button', { name: 'Create these roles (3)' })).toBeTruthy();
  });

  it('is not there when every row has a role, or for a counted slot alone', () => {
    setupImport();
    type('Sarah Chen (Standard Speech)\nBob (Ice Breaker)');
    expect(screen.queryByTestId('create-roles-offer')).toBeNull();
    type('Sarah Chen (Speaker 1)\nBob (Speaker 2)');
    expect(screen.queryByTestId('create-roles-offer')).toBeNull();
  });

  it('says "this role" for one', () => {
    setupImport();
    type('Li Wei (Word of the Day)\nSarah Chen (Standard Speech)');
    expect(screen.getByRole('button', { name: 'Create this role' })).toBeTruthy();
  });
});

describe('the panel (AC-22, AC-23)', () => {
  it('lists each role with its name, its rows and its times, every one unticked', () => {
    setupImport();
    type(AGENDA);
    fireEvent.click(screen.getByRole('button', { name: 'Create these roles (3)' }));

    expect(within(panel()).getByText('0 of 3 ticked')).toBeTruthy();
    expect(rows()).toHaveLength(3);
    for (const row of rows()) expect(within(row).getByRole('checkbox').checked).toBe(false);
    expect(screen.getByRole('textbox', { name: 'Name for Ah Counter' }).value).toBe('Ah Counter');
    expect(within(rows()[1]).getByText('2 rows')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Green for Grammarian' }).value).toBe('2:00');
    expect(screen.getByRole('textbox', { name: 'Yellow for Grammarian' }).value).toBe('2:30');
    expect(screen.getByRole('textbox', { name: 'Red for Grammarian' }).value).toBe('3:00');
    expect(within(rows()[0]).getByText('From the agenda: 2–3 min')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Red for Word of the Day' }).value).toBe('1:00');
    expect(within(rows()[2]).getByText('Check the times: the agenda gives no length')).toBeTruthy();
    expect(createButton().disabled).toBe(true);
    expect(createButton().textContent).toContain('Create roles');
  });

  it('ticks all with Select all, and counts the ticked ones on the button', () => {
    setupImport();
    type(AGENDA);
    fireEvent.click(screen.getByRole('button', { name: 'Create these roles (3)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(createButton().textContent).toContain('Create 3 roles');
    expect(createButton().disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(createButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create Grammarian' }));
    expect(createButton().textContent).toContain('Create 1 role');
  });

  it('keeps Create off while a ticked row fails Save\'s checks, and says why', () => {
    setupImport();
    type(AGENDA);
    fireEvent.click(screen.getByRole('button', { name: 'Create these roles (3)' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create Grammarian' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name for Grammarian' }), { target: { value: 'Speech Evaluation' } });
    expect(within(rows()[0]).getByText('You already have a role with this name.')).toBeTruthy();
    expect(createButton().disabled).toBe(true);

    fireEvent.change(screen.getByRole('textbox', { name: 'Name for Grammarian' }), { target: { value: 'Grammarian' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Yellow for Grammarian' }), { target: { value: '1:00' } });
    expect(within(rows()[0]).getByText('Yellow must be after green.')).toBeTruthy();
    expect(createButton().disabled).toBe(true);

    // An unticked row is not checked: untick the bad one and Create comes back for the others.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create Grammarian' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create Ah Counter' }));
    expect(createButton().disabled).toBe(false);
  });
});

describe('Back and Create (AC-24, AC-25)', () => {
  it('goes back to the import as it was, creating nothing', () => {
    const { app, options } = setupImport();
    type(AGENDA);
    fireEvent.click(screen.getByRole('button', { name: 'Create these roles (3)' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create Grammarian' }));
    fireEvent.click(within(panel()).getByRole('button', { name: 'Back' }));

    expect(screen.queryByTestId('create-roles-panel')).toBeNull();
    expect(box().value).toBe(AGENDA);
    expect(screen.getByRole('status').textContent).toContain('Found 5 speakers. 4 need a role');
    expect(app.createRoles).not.toHaveBeenCalled();
    expect(options.importText).not.toHaveBeenCalled();
  });

  it('creates the ticked roles, re-reads the paste with them, and adds nothing yet', async () => {
    const { app, options } = setupImport();
    type(AGENDA);
    fireEvent.click(screen.getByRole('button', { name: 'Create these roles (3)' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create Grammarian' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create Ah Counter' }));
    await act(async () => fireEvent.click(createButton()));

    expect(app.createRoles).toHaveBeenCalledTimes(1);
    const [roles, meta] = app.createRoles.mock.calls[0];
    expect(roles.map((role) => [role.name, role.rules.green, role.rules.yellow, role.rules.red])).toEqual([
      ['Grammarian', 120, 150, 180],
      ['Ah Counter', 60, 90, 120],
    ]);
    expect(meta).toEqual({ offered: 3, ticked: 2, names_edited: 0, times_edited: 0, step: 'paste' });
    expect(options.notify).toHaveBeenCalledWith('Created 2 roles: Grammarian, Ah Counter', 'success');
    // Back on the import: the rows naming them have a role now; Word of the Day still needs one.
    expect(screen.queryByTestId('create-roles-panel')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Found 5 speakers. 1 needs a role');
    expect(screen.getByRole('button', { name: 'Create this role' })).toBeTruthy();
    expect(options.importText).not.toHaveBeenCalled();
  });

  it('reads the paste through a role created under another name, and imports with it', async () => {
    const { app, options } = setupImport();
    type(AGENDA);
    fireEvent.click(screen.getByRole('button', { name: 'Create these roles (3)' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create Ah Counter' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name for Ah Counter' }), { target: { value: 'Ah-Counter Report' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Green for Ah Counter' }), { target: { value: '0:45' } });
    await act(async () => fireEvent.click(createButton()));

    expect(app.createRoles.mock.calls[0][1]).toMatchObject({ names_edited: 1, times_edited: 1 });
    expect(screen.getByRole('status').textContent).toContain('Found 5 speakers. 2 need a role');
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(options.importText).toHaveBeenCalledWith(AGENDA, { aliases: { 'Ah Counter': 'Ah-Counter Report' } });
  });

  it('stays as it was when creating is cancelled (the club list\'s question)', async () => {
    const { options } = setupImport({ app: { createRoles: vi.fn(async () => null) } });
    type(AGENDA);
    fireEvent.click(screen.getByRole('button', { name: 'Create these roles (3)' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create Grammarian' }));
    await act(async () => fireEvent.click(createButton()));

    expect(panel()).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Create Grammarian' }).checked).toBe(true);
    expect(options.notify).not.toHaveBeenCalled();
  });
});

describe('the offer on the AI review (AC-21, AC-25)', () => {
  it('creates the roles and puts them on the review\'s rows, which stop asking for one', async () => {
    const { app, options } = setupImport();
    type('7:05 Speech by Sarah Chen');
    fireEvent.click(screen.getByRole('button', { name: 'Read with AI' }));
    await screen.findByTestId('agenda-import-review');

    expect(screen.getByTestId('create-roles-offer').textContent).toContain("2 roles aren't in your list: Grammarian, Ah Counter.");
    fireEvent.click(screen.getByRole('button', { name: 'Create these roles (2)' }));
    expect(screen.getByRole('textbox', { name: 'Green for Grammarian' }).value).toBe('2:00');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create Grammarian' }));
    await act(async () => fireEvent.click(createButton()));

    expect(app.createRoles.mock.calls[0][1].step).toBe('review');
    const review = screen.getByTestId('agenda-import-review');
    expect(within(review).getByText('Grammarian')).toBeTruthy();
    expect(within(review).getByText('Ah Counter: you pick the role after adding')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add 3 speakers' }));
    expect(options.importItems.mock.calls[0][0][1]).toEqual({ name: 'Priya Sharma', role: 'Grammarian', roleText: 'Grammarian', slotLength: { min: 120, max: 180 } });
  });
});

describe('without the options', () => {
  it('offers nothing', () => {
    setupImport({ options: { planRoles: undefined, checkRoles: undefined, createRoles: undefined } });
    type(AGENDA);
    expect(screen.queryByTestId('create-roles-offer')).toBeNull();
  });
});

describe('useCreateRoles and the offer on their own, as the Agenda tab uses them', () => {
  it('starts from the rows given, and calls onCreated with the roles and their rows', async () => {
    const app = appOptions();
    const onCreated = vi.fn();
    const offered = rolesToCreate([{ roleText: 'Toast' }, {}, { roleText: 'Toast' }], app.roles);
    let create;
    function Harness() {
      create = useCreateRoles({ checkRoles: app.checkRoles, createRoles: app.createRoles, onCreated, notify: vi.fn() });
      return create.isOpen ? (
        <CreateRolesPanel create={create} variant="sheet" />
      ) : (
        <CreateRolesOffer roles={offered} onOpen={() => create.start(offered)} tone="red" />
      );
    }
    render(<Harness />);
    expect(screen.queryByTestId('create-roles-offer')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create this role' }));
    // The sheet look puts Back first.
    const buttons = within(panel()).getAllByRole('button').map((button) => button.textContent);
    expect(buttons.slice(-2)).toEqual(['Back', 'Create roles']);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create Toast' }));
    await act(async () => fireEvent.click(createButton()));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onCreated.mock.calls[0][0]).toEqual([
      { written: 'Toast', name: 'Toast', rows: [0, 2], rules: { green: 30, yellow: 45, red: 60, graceAfterRed: expect.any(Number) } },
    ]);
    expect(screen.queryByTestId('create-roles-panel')).toBeNull();
  });
});
