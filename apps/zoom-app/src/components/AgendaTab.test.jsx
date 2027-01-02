import '@testing-library/jest-dom';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  CLUB_PRESETS_STORAGE_KEY,
  CLUB_STORAGE_KEY,
  loadRoleRules,
  resetClubForTests,
  resetEntitlementForTests,
  resetFlagsForTests,
  setEntitlement,
  setFlags,
} from '@toastmaster-timer/shared';
import { ToastProvider } from '../context/ToastContext';
import { TimerProvider } from '../context/TimerContext';
import AgendaTab from './AgendaTab';
import { trackEvent } from '../utils/posthog';

// Stubbed rather than imported: the real module pulls in @zoom/appssdk, which
// hangs vitest under jsdom.
vi.mock('../utils/zoomSdk', () => ({
  applyOverlay: vi.fn(),
  removeOverlay: vi.fn(),
  getBackgroundUrl: vi.fn((color) => `/backgrounds/${color}.png`),
  isOverlayActive: vi.fn(() => false),
  getOverlayMode: vi.fn(() => 'card'),
  isVideoOverlayMode: vi.fn(() => false),
  setOverlayTimeLabel: vi.fn(),
  OVERLAY_MODE_CARD: 'card',
}));
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));
// The real dialog loads Stripe's prices; what matters here is that it opens, and from where.
vi.mock('./UpgradeModal', () => ({
  default: ({ source }) => <div role="dialog" aria-label="Upgrade to Pro">{source}</div>,
}));

function renderWithProviders(ui) {
  return render(
    <ToastProvider>
      <TimerProvider>{ui}</TimerProvider>
    </ToastProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.mocked(trackEvent).mockClear();
  resetFlagsForTests();
  resetEntitlementForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Agenda tab -> Import Text, paste into the one box, press the main button. */
const openImport = (user) => user.click(screen.getByRole('button', { name: /import text/i }));
const pasteAgenda = async (user, text) => {
  await openImport(user);
  await user.click(screen.getByRole('textbox', { name: 'Agenda text' }));
  await user.paste(text);
};
const importPaste = async (user, text) => {
  await pasteAgenda(user, text);
  await user.click(screen.getByRole('button', { name: /^import$/i }));
};
const savedAgenda = () => JSON.parse(localStorage.getItem('toastmaster_agenda'));

// A schedule in no format the app reads: clock times and free wording.
const UNKNOWN_FORMAT = [
  '6:30 PM  Call to order, Sergeant at Arms: Mike',
  '6:40 PM  Speech 1: "My Journey" by John Smith, 5 to 7 minutes',
  '6:50 PM  Evaluation of speech 1 by Mary Jones',
].join('\n');

describe('AgendaTab', () => {
  it('edits a speaker who follows the saved Custom times, or is switched to Custom, on the saved times of now (#379)', async () => {
    localStorage.setItem('toastmaster_role_rules', JSON.stringify({ Custom: { green: 90, yellow: 120, red: 150, graceAfterRed: 15 } }));
    localStorage.setItem('toastmaster_agenda', JSON.stringify([
      { id: 'c', name: 'Cy', role: 'Custom', rules: { green: 15, yellow: 30, red: 45, graceAfterRed: 15 }, savedTimes: true, completed: false },
      { id: 'a', name: 'Ana', role: 'Ice Breaker', rules: { green: 240, yellow: 300, red: 360, graceAfterRed: 30 }, completed: false },
    ]));
    const user = userEvent.setup();
    renderWithProviders(<AgendaTab />);
    const green = () => ['min', 'sec'].map((part) => document.querySelector(`[data-ph-capture-attribute-control="time-green-${part}"]`).value);
    const [editCy, editAna] = document.querySelectorAll('[data-ph-capture-attribute-control="agenda-edit"]');

    await user.click(editCy);
    expect(green()).toEqual(['1', '30']);
    await user.click(screen.getByRole('button', { name: /^cancel$/i }));

    await user.click(editAna);
    await user.selectOptions(document.querySelector('.fixed select'), 'Custom');
    expect(green()).toEqual(['1', '30']);
  });

  it('starts a new Custom speaker on the saved times, and one with own times on those (#379)', async () => {
    localStorage.setItem('toastmaster_role_rules', JSON.stringify({ Custom: { green: 90, yellow: 120, red: 150, graceAfterRed: 15 } }));
    localStorage.setItem('toastmaster_agenda', JSON.stringify([
      { id: 'c', name: 'Cy', role: 'Custom', rules: { green: 15, yellow: 30, red: 45, graceAfterRed: 15 }, completed: false },
    ]));
    const user = userEvent.setup();
    renderWithProviders(<AgendaTab />);
    const green = () => ['min', 'sec'].map((part) => document.querySelector(`[data-ph-capture-attribute-control="time-green-${part}"]`).value);

    await user.click(screen.getByRole('button', { name: /add item/i }));
    await user.selectOptions(document.querySelector('.fixed select'), 'Custom');
    expect(green()).toEqual(['1', '30']);
    await user.click(screen.getByRole('button', { name: /^cancel$/i }));

    await user.click(document.querySelector('[data-ph-capture-attribute-control="agenda-edit"]'));
    expect(green()).toEqual(['0', '15']);
  });

  describe('roles that need picking (#91)', () => {
    const importSimple = importPaste;
    const row = (name) => screen.getByText(name, { selector: '.font-medium' }).closest('[data-needs-role], div.flex');
    const banner = () => screen.queryByText(/a role\. Nothing was guessed/);

    it('highlights lines whose role is not one of yours, and says how many', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await importSimple(user, 'David Kim (Table Topics Speech)\nAlex (Table Topics)\nBob');

      expect(await screen.findByText('Imported 3 speaker(s). 2 need a role')).toBeInTheDocument();
      expect(banner()).toHaveTextContent('2 rows need a role');
      expect(row('David Kim')).not.toHaveAttribute('data-needs-role');
      expect(screen.getByText('(Table Topics Speech)')).toBeInTheDocument();
      expect(row('Alex')).toHaveAttribute('data-needs-role', 'true');
      expect(screen.getByText('(Table Topics) is not one of your roles')).toBeInTheDocument();
      expect(row('Bob')).toHaveAttribute('data-needs-role', 'true');
      expect(screen.getByText('No role given')).toBeInTheDocument();
    });

    it('keeps the plain toast when every line matched', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await importSimple(user, 'Ana (ice breaker)\nBen (Standard Speech)');

      expect(await screen.findByText('Imported 2 speaker(s)')).toBeInTheDocument();
      expect(banner()).not.toBeInTheDocument();
    });

    it('sets the picked role and its rules, and clears the highlight', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await importSimple(user, 'Alex (Table Topics)');

      await user.selectOptions(screen.getByRole('combobox', { name: 'Pick a role for Alex' }), 'Table Topics Speech');

      expect(row('Alex')).not.toHaveAttribute('data-needs-role');
      expect(screen.getByText('(Table Topics Speech)')).toBeInTheDocument();
      expect(banner()).not.toBeInTheDocument();
      expect(savedAgenda()[0]).toMatchObject({
        name: 'Alex',
        role: 'Table Topics Speech',
        rules: { green: 60, yellow: 90, red: 120 },
      });
    });

    it('asks for a role instead of opening the Live tab', async () => {
      const user = userEvent.setup();
      const onSwitchToLive = vi.fn();
      renderWithProviders(<AgendaTab onSwitchToLive={onSwitchToLive} />);
      await importSimple(user, 'Alex (Table Topics)');

      await user.click(screen.getByText('Alex'));

      expect(onSwitchToLive).not.toHaveBeenCalled();
      expect(await screen.findByText('Pick a role for Alex first')).toBeInTheDocument();
    });

    it('starts the Edit modal on "Pick a role…" and only saves once one is picked', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await importSimple(user, 'Alex (Table Topics)');

      await user.click(screen.getByRole('button', { name: 'Edit Alex' }));
      const modal = screen.getByText('Edit Speaker').closest('.bg-white');
      const select = within(modal).getByRole('combobox');
      expect(select).toHaveValue('');
      expect(within(modal).getByRole('button', { name: /^update$/i })).toBeDisabled();

      await user.selectOptions(select, 'Short Roles');
      await user.click(within(modal).getByRole('button', { name: /^update$/i }));

      expect(row('Alex')).not.toHaveAttribute('data-needs-role');
      expect(savedAgenda()[0]).toMatchObject({ role: 'Short Roles', rules: { green: 30, yellow: 45, red: 60 } });
    });

    it('highlights a row saved earlier with a role that is not listed, but not a completed one', () => {
      localStorage.setItem('toastmaster_agenda', JSON.stringify([
        { id: '1', name: 'Old', role: 'Table Topics', completed: false },
        { id: '2', name: 'Done', role: 'Table Topics', completed: true },
      ]));
      renderWithProviders(<AgendaTab />);

      expect(row('Old')).toHaveAttribute('data-needs-role', 'true');
      expect(row('Done')).not.toHaveAttribute('data-needs-role');
      expect(banner()).toHaveTextContent('1 row needs a role');
    });

    it('highlights a row whose role was removed in Edit Rules', () => {
      localStorage.setItem('toastmaster_hidden_builtin_roles', JSON.stringify(['Ice Breaker']));
      localStorage.setItem('toastmaster_agenda', JSON.stringify([
        { id: '1', name: 'Sam', role: 'Ice Breaker', completed: false },
      ]));
      renderWithProviders(<AgendaTab />);

      expect(row('Sam')).toHaveAttribute('data-needs-role', 'true');
      expect(screen.getByText('(Ice Breaker) is not one of your roles')).toBeInTheDocument();
    });

    it('starts Add Item on the first listed role when Standard Speech is hidden', async () => {
      localStorage.setItem('toastmaster_hidden_builtin_roles', JSON.stringify(['Standard Speech']));
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await user.click(screen.getByRole('button', { name: /add item/i }));
      expect(screen.getByRole('combobox')).toHaveValue('Short Roles');
      await user.type(screen.getByPlaceholderText(/enter speaker name/i), 'Kai');
      await user.click(screen.getByRole('button', { name: /^add$/i }));

      expect(row('Kai')).not.toHaveAttribute('data-needs-role');
    });

    it('imports (Take a Break) as a break, which never needs a role', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await importSimple(user, 'Coffee (Take a Break)');

      expect(await screen.findByText('Imported 1 speaker(s)')).toBeInTheDocument();
      expect(row('Coffee')).not.toHaveAttribute('data-needs-role');
      expect(savedAgenda()[0]).toMatchObject({ role: 'Take a Break', rules: { countdown: true, red: 600 } });
    });

    it('records the pick in analytics', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await importSimple(user, 'Alex (Table Topics)');

      await user.selectOptions(screen.getByRole('combobox', { name: 'Pick a role for Alex' }), 'Table Topics Speech');

      expect(trackEvent).toHaveBeenCalledWith('agenda_role_picked', { is_custom: false });
    });
  });
  describe('Create these roles (#241)', () => {
    const AGENDA = ['Sarah Chen (Standard Speech)', 'Priya Sharma (Grammarian, 2-3 min)', 'Jordan Blake (Ah Counter)', 'Ana Costa (Ah Counter)'].join('\n');
    const panel = () => screen.getByTestId('create-roles-panel');

    /** A device running its club's role list, as PollTab.test.jsx sets one up. */
    function joinClub() {
      setFlags({ pro: true });
      localStorage.setItem(
        CLUB_STORAGE_KEY,
        JSON.stringify({
          uid: 'member-uid',
          lastRefreshAt: Date.now(),
          ver: 3,
          club: { id: 'club-1', name: 'Downtown Speakers' },
          kit: null,
          badge: null,
          timezone: null,
          role: null,
          plan: 'pro',
          entitled: true,
          status: 'active',
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false,
          source: 'club',
        })
      );
      localStorage.setItem(
        CLUB_PRESETS_STORAGE_KEY,
        JSON.stringify({ rules: { 'Contest Speech': { green: 111, yellow: 222, red: 333, graceAfterRed: 30 } }, order: ['Contest Speech'], hiddenBuiltins: [], publishedBy: 'admin', publishedAt: 1 })
      );
      resetClubForTests();
    }
    afterEach(() => {
      localStorage.clear();
      resetClubForTests();
    });

    it('creates roles from the import, then imports the rows with them', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await pasteAgenda(user, AGENDA);
      expect(screen.getByTestId('create-roles-offer')).toHaveTextContent("2 roles aren't in your list: Grammarian, Ah Counter.");

      await user.click(screen.getByRole('button', { name: 'Create these roles (2)' }));
      expect(screen.getByRole('dialog', { name: 'Create roles' })).toBeInTheDocument();
      await user.click(within(panel()).getByRole('button', { name: 'Select all' }));
      await user.click(within(panel()).getByRole('button', { name: 'Create 2 roles' }));

      expect(await screen.findByText('Created 2 roles: Grammarian, Ah Counter')).toBeInTheDocument();
      expect(loadRoleRules()).toMatchObject({ Grammarian: { green: 120, yellow: 150, red: 180 }, 'Ah Counter': { green: 30, yellow: 45, red: 60 } });
      expect(trackEvent).toHaveBeenCalledWith('agenda_roles_created', { offered: 2, ticked: 2, names_edited: 0, times_edited: 0, created: 2, step: 'paste' });
      expect(trackEvent).toHaveBeenCalledWith('role_added', expect.objectContaining({ role: 'Grammarian', surface: 'agenda' }));
      // Nothing was added to the agenda yet; the import now finds every role.
      expect(savedAgenda()).toBeNull();
      expect(screen.getByRole('status')).toHaveTextContent('Found 4 speakers.');
      await user.click(screen.getByRole('button', { name: /^import$/i }));
      expect(savedAgenda().map((item) => [item.name, item.role])).toEqual([
        ['Sarah Chen', 'Standard Speech'],
        ['Priya Sharma', 'Grammarian'],
        ['Jordan Blake', 'Ah Counter'],
        ['Ana Costa', 'Ah Counter'],
      ]);
      expect(screen.queryByText(/rows? needs? a role/)).toBeNull();
    });

    it('creates roles from the "rows need a role" banner and gives them to those rows', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await importPaste(user, AGENDA);
      expect(savedAgenda()[1]).toMatchObject({ name: 'Priya Sharma', role: 'Grammarian', slotLength: { min: 120, max: 180 } });

      await user.click(screen.getByRole('button', { name: 'Create these roles (2)' }));
      await user.click(screen.getByRole('checkbox', { name: 'Create Ah Counter' }));
      await user.clear(screen.getByRole('textbox', { name: 'Name for Ah Counter' }));
      await user.type(screen.getByRole('textbox', { name: 'Name for Ah Counter' }), 'Ah-Counter Report');
      await user.click(within(panel()).getByRole('button', { name: 'Create 1 role' }));

      expect(await screen.findByText('Created Ah-Counter Report')).toBeInTheDocument();
      const rows = savedAgenda();
      expect(rows.map((item) => item.role)).toEqual(['Standard Speech', 'Grammarian', 'Ah-Counter Report', 'Ah-Counter Report']);
      expect(rows[2].rules).toMatchObject({ green: 30, yellow: 45, red: 60 });
      expect(trackEvent).toHaveBeenCalledWith('agenda_roles_created', expect.objectContaining({ step: 'agenda', names_edited: 1, created: 1 }));
      // Grammarian, left unticked, still asks for its role.
      expect(screen.getByText('1 row needs a role', { exact: false })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Create this role' })).toBeInTheDocument();
    });

    it('asks first on a device running its club\'s list, and creates nothing when cancelled', async () => {
      joinClub();
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await pasteAgenda(user, AGENDA);
      // The club's list is the one role the club published, so Standard Speech is missing too.
      await user.click(screen.getByRole('button', { name: /^Create these roles/ }));
      await user.click(screen.getByRole('checkbox', { name: 'Create Grammarian' }));
      await user.click(within(panel()).getByRole('button', { name: 'Create 1 role' }));

      expect(await screen.findByText('Make your own copy?')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.getByRole('checkbox', { name: 'Create Grammarian' })).toBeChecked();
      expect(loadRoleRules()?.Grammarian).toBeUndefined();

      await user.click(within(panel()).getByRole('button', { name: 'Create 1 role' }));
      await user.click(await screen.findByRole('button', { name: 'Make my copy' }));
      expect(await screen.findByText('Created Grammarian')).toBeInTheDocument();
      expect(loadRoleRules()).toMatchObject({ 'Contest Speech': { green: 111 }, Grammarian: { green: 120 } });
      expect(trackEvent).toHaveBeenCalledWith('club_presets_forked', { surface: 'zoom', club_id: 'club-1' });
    });
  });

  describe('one paste box, one reader (#111)', () => {
    it('has one text box and no format tabs', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await openImport(user);

      const dialog = screen.getByRole('dialog', { name: 'Import Speakers' });
      expect(within(dialog).getAllByRole('textbox')).toHaveLength(1);
      expect(within(dialog).queryByRole('button', { name: 'EasySpeak Format' })).not.toBeInTheDocument();
      expect(within(dialog).queryByRole('button', { name: 'Simple Format' })).not.toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: /^import$/i })).toBeDisabled();
    });

    it('reads a table of roles and names, and says what it left out', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await pasteAgenda(user, 'Toastmaster\tRachel Adams\n1st Speaker\tSarah Chen\n1st Evaluator\tEmily Brown\nGrammarian\tPriya Sharma');
      // No default role is called "1st Speaker" or "Grammarian": a role is matched by its own name.
      expect(screen.getByRole('status')).toHaveTextContent(
        'Found 3 speakers. 3 need a role: you pick it after import. 1 left out: the timer does not time that role.'
      );
      await user.click(screen.getByRole('button', { name: /^import$/i }));

      expect(await screen.findByText('Imported 3 speaker(s). 3 need a role')).toBeInTheDocument();
      expect(savedAgenda().map((item) => [item.name, item.role, Boolean(item.rules)])).toEqual([
        ['Sarah Chen', '1st Speaker', false],
        ['Emily Brown', '1st Evaluator', false],
        ['Priya Sharma', 'Grammarian', false],
      ]);
      expect(trackEvent).toHaveBeenCalledWith('agenda_imported', {
        import_type: 'bulk',
        items_count: 3,
        custom_role_count: 0,
        needs_role_count: 3,
        left_out_count: 1,
      });
    });

    it("puts the rows of a table on the user's own roles of those names, and asks for the rest", async () => {
      // A club that removed every built-in role and made its own.
      const oneMinute = { green: 30, yellow: 45, red: 60, graceAfterRed: 15 };
      localStorage.setItem(
        'toastmaster_hidden_builtin_roles',
        JSON.stringify(['Short Roles', 'Table Topics Speech', 'Table Topics Evaluation', 'Standard Speech', 'Ice Breaker', 'Speech Evaluation', 'General Evaluation', 'Custom'])
      );
      localStorage.setItem('toastmaster_role_rules', JSON.stringify({ Grammarian: { green: 15, yellow: 30, red: 45, graceAfterRed: 10 }, '1min Role': oneMinute }));
      localStorage.setItem('toastmaster_role_order', JSON.stringify(['Grammarian', '1min Role']));
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await pasteAgenda(user, '1st Speaker\tSarah Chen\nGrammarian\tPriya Sharma\nAh Counter\tJordan Blake');
      expect(screen.getByRole('status')).toHaveTextContent('Found 3 speakers. 2 need a role: you pick it after import.');
      await user.click(screen.getByRole('button', { name: /^import$/i }));

      expect(await screen.findByText('Imported 3 speaker(s). 2 need a role')).toBeInTheDocument();
      // The Grammarian landed on the club's own Grammarian; the other two say what the agenda called them.
      expect(screen.getByText('(1st Speaker) is not one of your roles')).toBeInTheDocument();
      expect(screen.getByText('(Ah Counter) is not one of your roles')).toBeInTheDocument();
      expect(screen.queryByRole('combobox', { name: 'Pick a role for Priya Sharma' })).not.toBeInTheDocument();
      expect(savedAgenda().map((item) => [item.name, item.role, Boolean(item.rules)])).toEqual([
        ['Sarah Chen', '1st Speaker', false],
        ['Priya Sharma', 'Grammarian', true],
        ['Jordan Blake', 'Ah Counter', false],
      ]);

      // Picked by hand, a row times with that role's own rules.
      await user.selectOptions(screen.getByRole('combobox', { name: 'Pick a role for Jordan Blake' }), '1min Role');
      await waitFor(() => expect(savedAgenda()[2]).toMatchObject({ name: 'Jordan Blake', role: '1min Role', rules: oneMinute }));
    });

    it('reads "Name (Role)" lines', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await pasteAgenda(user, 'Ana (Ice Breaker)\nAlex (Table Topics)');
      expect(screen.getByRole('status')).toHaveTextContent('Found 2 speakers. 1 needs a role: you pick it after import.');
      await user.click(screen.getByRole('button', { name: /^import$/i }));

      expect(await screen.findByText('Imported 2 speaker(s). 1 needs a role')).toBeInTheDocument();
      expect(trackEvent).toHaveBeenCalledWith('agenda_imported', expect.objectContaining({ import_type: 'bulk', items_count: 2, needs_role_count: 1 }));
    });

    it('leaves a way out when a paste has nobody to time', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      // Only roles the timer does not time: no row to add, and no dead end either.
      await pasteAgenda(user, 'Toastmaster\tRachel Adams\nTimer\tSam Lee');

      expect(screen.getByRole('status')).toHaveTextContent('Nobody to time here. 2 left out: the timer does not time those roles.');
      expect(screen.getByRole('button', { name: /^import$/i })).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'Add each line as a speaker' }));
      expect(await screen.findByText('Imported 2 speaker(s). 2 need a role')).toBeInTheDocument();
    });

    it('reads one speaker pasted with the speech details as one row', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      // Two of the three lines end in brackets: they describe the speech, and are no speakers.
      await pasteAgenda(user, '1st Speaker\tSarah Chen\nIcebreaker (#1 Pathways: Ice Breaker, Dynamic Leadership)\n(4:00-6:00 min)');

      expect(screen.getByRole('status')).toHaveTextContent('Found 1 speaker. 1 needs a role: you pick it after import.');
      await user.click(screen.getByRole('button', { name: /^import$/i }));
      // The role is the agenda's "1st Speaker", not a guess from the speech's project.
      expect(savedAgenda()).toMatchObject([{ name: 'Sarah Chen', role: '1st Speaker' }]);
    });

    it('reads a role set off by a dash or a colon, and a role in any spelling', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await pasteAgenda(user, 'Ana - Ice Breaker\nSTANDARDSPEECH: Ben\nCy | speech-evaluation');
      expect(screen.getByRole('status')).toHaveTextContent('Found 3 speakers.');
      await user.click(screen.getByRole('button', { name: /^import$/i }));

      expect(await screen.findByText('Imported 3 speaker(s)')).toBeInTheDocument();
      expect(savedAgenda().map((item) => [item.name, item.role])).toEqual([
        ['Ana', 'Ice Breaker'],
        ['Ben', 'Standard Speech'],
        ['Cy', 'Speech Evaluation'],
      ]);
    });

    it('adds nothing from a text it cannot tell the rows of, and offers each line as a speaker', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await pasteAgenda(user, UNKNOWN_FORMAT);

      expect(screen.getByRole('status')).toHaveTextContent("We don't recognise this format.");
      expect(screen.getByRole('button', { name: /^import$/i })).toBeDisabled();
      expect(savedAgenda()).toBeNull();
      // AI import is not released here: no trace of it.
      expect(screen.queryByRole('button', { name: /read with ai/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /upload a photo or file/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'See Pro' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Add each line as a speaker' }));

      expect(await screen.findByText('Imported 3 speaker(s). 3 need a role')).toBeInTheDocument();
      expect(savedAgenda()).toHaveLength(3);
    });

    it('forgets the text when the dialog is cancelled', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await pasteAgenda(user, 'Ana (Ice Breaker)');
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      await openImport(user);

      expect(screen.getByRole('textbox', { name: 'Agenda text' })).toHaveValue('');
    });
  });

  describe('AI import (#111)', () => {
    const AI_ITEMS = [
      { name: 'John Smith', role: 'Standard Speech', roleText: 'Speech 1' },
      { name: 'Mary Jones', role: 'Speech Evaluation', roleText: 'Evaluation' },
      { name: 'Raj Patel', role: null, roleText: 'Word of the day' },
    ];
    const answer = (body, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
    const asPro = () => {
      setFlags({ pro: true, agenda_ai: true });
      setEntitlement({ plan: 'pro', entitled: true, source: 'subscription' });
    };
    const asFree = () => {
      setFlags({ pro: true, agenda_ai: true });
      setEntitlement({ plan: 'free', entitled: false });
    };

    it('reads a text no format matched, lists what it found, and adds it only on confirm', async () => {
      asPro();
      const fetchMock = answer({ items: AI_ITEMS, via: 'ai', provider: 'workers-ai' });
      vi.stubGlobal('fetch', fetchMock);
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await pasteAgenda(user, UNKNOWN_FORMAT);
      await user.click(screen.getByRole('button', { name: 'Read with AI' }));

      const found = await screen.findByRole('list', { name: 'Speakers found' });
      expect(screen.getByText(/AI found 3 speakers/)).toBeInTheDocument();
      expect(within(found).getByText('John Smith')).toBeInTheDocument();
      expect(within(found).getByText('Standard Speech · Speech 1')).toBeInTheDocument();
      expect(within(found).getByText('Word of the day: you pick the role after adding')).toBeInTheDocument();
      expect(savedAgenda()).toBeNull();

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('/api/agenda/import');
      const sent = JSON.parse(init.body);
      expect(sent.text).toBe(UNKNOWN_FORMAT);
      expect(sent.roles).toContain('Standard Speech');
      expect(sent.roles).not.toContain('Custom');

      await user.click(screen.getByRole('button', { name: 'Add 3 speakers' }));

      expect(await screen.findByText('Imported 3 speaker(s). 1 needs a role')).toBeInTheDocument();
      expect(savedAgenda()).toMatchObject([
        { name: 'John Smith', role: 'Standard Speech', rules: { green: 300, yellow: 360, red: 420 } },
        { name: 'Mary Jones', role: 'Speech Evaluation' },
        { name: 'Raj Patel', role: 'Word of the day' },
      ]);
      expect(savedAgenda()[2].rules).toBeUndefined();
      expect(trackEvent).toHaveBeenCalledWith(
        'agenda_imported',
        expect.objectContaining({ import_type: 'ai', source: 'paste', provider: 'workers-ai', items_count: 3, needs_role_count: 1 })
      );
    });

    it('keeps the slot of a short role beside it, and never takes a role that is not listed', async () => {
      asPro();
      // Ice Breaker was removed in Edit Rules; a stale client or a hand-made answer could still name it.
      localStorage.setItem('toastmaster_hidden_builtin_roles', JSON.stringify(['Ice Breaker']));
      vi.stubGlobal(
        'fetch',
        answer({
          items: [
            { name: 'Priya Sharma', role: 'Short Roles', roleText: 'Grammarian' },
            { name: 'Sarah Chen', role: 'Ice Breaker', roleText: 'Speech 1' },
            { name: 'Mallory', role: 'Made-up Role', roleText: '' },
            // The reader gave no role; the slot's wording happens to be one of the user's roles.
            { name: 'Raj Patel', role: null, roleText: 'Standard Speech' },
          ],
          via: 'ai',
          provider: 'workers-ai',
        })
      );
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await pasteAgenda(user, UNKNOWN_FORMAT);
      await user.click(screen.getByRole('button', { name: 'Read with AI' }));
      const found = await screen.findByRole('list', { name: 'Speakers found' });
      // The slot as the agenda worded it sits beside the role it was given.
      expect(within(found).getByText('Short Roles · Grammarian')).toBeInTheDocument();
      expect(found.querySelectorAll('[data-needs-role]')).toHaveLength(3);

      await user.click(screen.getByRole('button', { name: 'Add 4 speakers' }));

      expect(await screen.findByText('Imported 4 speaker(s). 3 need a role')).toBeInTheDocument();
      const [priya, sarah, mallory, raj] = savedAgenda();
      // Not passed off as Standard Speech with no rules behind it: it asks for a role.
      expect(raj).toMatchObject({ name: 'Raj Patel', role: '' });
      expect(raj.rules).toBeUndefined();
      expect(priya).toMatchObject({ role: 'Short Roles', originalShortRole: 'Grammarian', rules: { green: 30, yellow: 45, red: 60 } });
      // The slot as the agenda worded it is what the red row shows; no rules, so it cannot be timed yet.
      expect(sarah).toMatchObject({ name: 'Sarah Chen', role: 'Speech 1' });
      expect(sarah.rules).toBeUndefined();
      expect(mallory).toMatchObject({ name: 'Mallory', role: 'Made-up Role' });
      expect(mallory.rules).toBeUndefined();
    });

    it('leaves a row out of the list, and goes back to the text', async () => {
      asPro();
      vi.stubGlobal('fetch', answer({ items: AI_ITEMS, via: 'ai', provider: 'workers-ai' }));
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await pasteAgenda(user, UNKNOWN_FORMAT);
      await user.click(screen.getByRole('button', { name: 'Read with AI' }));
      await screen.findByRole('list', { name: 'Speakers found' });

      await user.click(screen.getByRole('button', { name: 'Leave out Raj Patel' }));
      expect(screen.getByRole('button', { name: 'Add 2 speakers' })).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Back' }));
      expect(screen.getByRole('textbox', { name: 'Agenda text' })).toHaveValue(UNKNOWN_FORMAT);
      expect(savedAgenda()).toBeNull();
    });

    it('shows why a read failed, adds nothing and keeps the text', async () => {
      asPro();
      vi.stubGlobal('fetch', answer({ error: 'unavailable' }, 502));
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await pasteAgenda(user, UNKNOWN_FORMAT);

      await user.click(screen.getByRole('button', { name: 'Read with AI' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('The AI reader is not available right now');
      expect(savedAgenda()).toBeNull();
      expect(screen.getByRole('textbox', { name: 'Agenda text' })).toHaveValue(UNKNOWN_FORMAT);
      expect(screen.getByRole('button', { name: 'add each line as a speaker' })).toBeInTheDocument();
    });

    it('offers the AI read for a text a format did match, too', async () => {
      asPro();
      const fetchMock = answer({ items: AI_ITEMS, via: 'ai', provider: 'workers-ai' });
      vi.stubGlobal('fetch', fetchMock);
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await pasteAgenda(user, 'John - speech one\nMary - evaluates John');

      await user.click(screen.getByRole('button', { name: 'Read it with AI' }));

      expect(await screen.findByRole('list', { name: 'Speakers found' })).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('reads an uploaded file and names it in the list', async () => {
      asPro();
      const fetchMock = answer({ items: AI_ITEMS.slice(0, 2), via: 'easyspeak', provider: null });
      vi.stubGlobal('fetch', fetchMock);
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await openImport(user);

      const file = new File(['%PDF-1.7 agenda'], 'agenda.pdf', { type: 'application/pdf' });
      await user.upload(screen.getByTestId('agenda-file-input'), file);

      expect(await screen.findByText(/Found 2 speakers in agenda\.pdf/)).toBeInTheDocument();
      const [, init] = fetchMock.mock.calls[0];
      expect(init.body).toBeInstanceOf(FormData);
      expect(init.body.get('file').name).toBe('agenda.pdf');

      await user.click(screen.getByRole('button', { name: 'Add 2 speakers' }));
      await waitFor(() => expect(savedAgenda()).toHaveLength(2));
      expect(trackEvent).toHaveBeenCalledWith(
        'agenda_imported',
        expect.objectContaining({ import_type: 'file', source: 'file', format: 'easyspeak', items_count: 2 })
      );
    });

    it('refuses a file type it cannot read without sending it', async () => {
      asPro();
      const fetchMock = answer({ items: AI_ITEMS });
      vi.stubGlobal('fetch', fetchMock);
      const user = userEvent.setup({ applyAccept: false });
      renderWithProviders(<AgendaTab />);
      await openImport(user);

      await user.upload(screen.getByTestId('agenda-file-input'), new File(['x'], 'agenda.pptx', { type: 'application/vnd.ms-powerpoint' }));

      expect(await screen.findByRole('alert')).toHaveTextContent("That file type can't be read");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('shows the AI read and the upload locked on a free plan, and opens the upgrade', async () => {
      asFree();
      const fetchMock = answer({ items: AI_ITEMS });
      vi.stubGlobal('fetch', fetchMock);
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await pasteAgenda(user, UNKNOWN_FORMAT);

      expect(screen.queryByRole('button', { name: 'Read with AI' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^import$/i })).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'See Pro' }));
      expect(await screen.findByRole('dialog', { name: 'Upgrade to Pro' })).toHaveTextContent('agenda_ai');

      await user.click(screen.getByRole('button', { name: 'Upload a photo or file (Pro)' }));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'add each line as a speaker' })).toBeInTheDocument();
    });

    it('locks the controls when the Worker says the plan has ended', async () => {
      asPro();
      vi.stubGlobal('fetch', answer({ error: 'upgrade_required', entitlement: { plan: 'free', entitled: false } }, 402));
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await pasteAgenda(user, UNKNOWN_FORMAT);

      await user.click(screen.getByRole('button', { name: 'Read with AI' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('AI import is a Pro feature.');
      // The Worker's answer locks the controls; the upgrade waits for the user's own click.
      expect(await screen.findByRole('button', { name: 'Upload a photo or file (Pro)' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Read with AI' })).not.toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: 'Upgrade to Pro' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'See Pro' }));
      expect(await screen.findByRole('dialog', { name: 'Upgrade to Pro' })).toBeInTheDocument();
    });

    it('shows nothing of AI import while the pro flag is off, even to a Pro plan', async () => {
      setFlags({ pro: false, agenda_ai: true });
      setEntitlement({ plan: 'pro', entitled: true });
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await pasteAgenda(user, UNKNOWN_FORMAT);

      expect(screen.queryByRole('button', { name: /read with ai/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /upload a photo or file/i })).not.toBeInTheDocument();
    });
  });
});
