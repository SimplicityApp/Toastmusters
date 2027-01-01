import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetEntitlementForTests, resetFlagsForTests, setEntitlement, setFlags } from '@toastmaster-timer/shared';
import AgendaTab from './AgendaTab';
import { renderWithProviders } from '../test/helpers';

/** Agenda tab -> Import Text, paste into the one box, press Import. */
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

beforeEach(() => {
  resetFlagsForTests();
  resetEntitlementForTests();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AgendaTab', () => {
  describe('empty state', () => {
    it('shows "No speakers in agenda" message', () => {
      renderWithProviders(<AgendaTab />);
      expect(screen.getByText(/no speakers in agenda/i)).toBeInTheDocument();
    });

    it('renders the Import Text button', () => {
      renderWithProviders(<AgendaTab />);
      expect(
        screen.getByRole('button', { name: /import text/i })
      ).toBeInTheDocument();
    });

    it('renders the Add Item button', () => {
      renderWithProviders(<AgendaTab />);
      expect(
        screen.getByRole('button', { name: /add item/i })
      ).toBeInTheDocument();
    });

    it('does NOT render a Clear All button when the agenda is empty', () => {
      renderWithProviders(<AgendaTab />);
      expect(
        screen.queryByRole('button', { name: /clear all/i })
      ).not.toBeInTheDocument();
    });
  });

  describe('Add Item modal', () => {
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

    it('opens the Add Speaker modal when Add Item is clicked', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await user.click(screen.getByRole('button', { name: /add item/i }));

      expect(screen.getByText('Add Speaker')).toBeInTheDocument();
    });

    it('shows a name input field inside the modal', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await user.click(screen.getByRole('button', { name: /add item/i }));

      expect(
        screen.getByPlaceholderText(/enter speaker name/i)
      ).toBeInTheDocument();
    });

    it('shows a role dropdown inside the modal', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await user.click(screen.getByRole('button', { name: /add item/i }));

      // There may be multiple comboboxes; the modal one should be inside the modal dialog
      const selects = screen.getAllByRole('combobox');
      expect(selects.length).toBeGreaterThan(0);
    });

    it('shows Add and Cancel buttons inside the modal', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await user.click(screen.getByRole('button', { name: /add item/i }));

      expect(screen.getByRole('button', { name: /^add$/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
    });

    it('closes the modal when Cancel is clicked', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await user.click(screen.getByRole('button', { name: /add item/i }));
      expect(screen.getByText('Add Speaker')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /cancel/i }));

      expect(screen.queryByText('Add Speaker')).not.toBeInTheDocument();
    });

    it('adds a speaker and shows them in the list after clicking Add', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await user.click(screen.getByRole('button', { name: /add item/i }));

      const nameInput = screen.getByPlaceholderText(/enter speaker name/i);
      await user.type(nameInput, 'Charlie');

      await user.click(screen.getByRole('button', { name: /^add$/i }));

      await waitFor(() => {
        expect(screen.getByText('Charlie')).toBeInTheDocument();
      });

      // Modal should be closed after adding
      expect(screen.queryByText('Add Speaker')).not.toBeInTheDocument();
    });

    it('shows Clear All button after at least one speaker is added', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await user.click(screen.getByRole('button', { name: /add item/i }));
      await user.type(screen.getByPlaceholderText(/enter speaker name/i), 'Dana');
      await user.click(screen.getByRole('button', { name: /^add$/i }));

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /clear all/i })).toBeInTheDocument();
      });
    });
  });

  describe('editing a speaker', () => {
    const addSpeaker = async (user, name) => {
      await user.click(screen.getByRole('button', { name: /add item/i }));
      await user.type(screen.getByPlaceholderText(/enter speaker name/i), name);
      await user.click(screen.getByRole('button', { name: /^add$/i }));
      await waitFor(() => {
        expect(screen.getByText(name)).toBeInTheDocument();
      });
    };

    it('keeps the speaker in their original position after a name change', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await addSpeaker(user, 'Alice');
      await addSpeaker(user, 'Bob');
      await addSpeaker(user, 'Carol');

      await user.click(screen.getByRole('button', { name: 'Edit Bob' }));
      const nameInput = screen.getByPlaceholderText(/enter speaker name/i);
      await user.clear(nameInput);
      await user.type(nameInput, 'Bobby');
      await user.click(screen.getByRole('button', { name: /^update$/i }));

      await waitFor(() => {
        expect(screen.getByText('Bobby')).toBeInTheDocument();
      });
      const order = screen
        .getAllByRole('button', { name: /^edit /i })
        .map((btn) => btn.getAttribute('aria-label').replace('Edit ', ''));
      expect(order).toEqual(['Alice', 'Bobby', 'Carol']);
    });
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
  });

  describe('Create these roles (#241)', () => {
    afterEach(() => localStorage.clear());

    it('creates roles from the import, then imports the rows with them', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await pasteAgenda(user, 'Ana (Ice Breaker)\nPriya (Grammarian, 2-3 min)\nLi (Ah Counter)');
      await user.click(screen.getByRole('button', { name: 'Create these roles (2)' }));
      const dialog = screen.getByRole('dialog', { name: 'Create roles' });
      await user.click(within(dialog).getByRole('checkbox', { name: 'Create Grammarian' }));
      await user.click(within(dialog).getByRole('button', { name: 'Create 1 role' }));

      expect(await screen.findByText('Created Grammarian')).toBeInTheDocument();
      expect(JSON.parse(localStorage.getItem('toastmaster_role_rules')).Grammarian).toMatchObject({ green: 120, yellow: 150, red: 180 });
      await user.click(screen.getByRole('button', { name: /^import$/i }));
      expect(savedAgenda().map((item) => item.role)).toEqual(['Ice Breaker', 'Grammarian', 'Ah Counter']);
      // Ah Counter, not created, still needs its role, and the banner offers it.
      expect(screen.getByText(/1 row needs a role/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Create this role' }));
      await user.click(screen.getByRole('checkbox', { name: 'Create Ah Counter' }));
      await user.click(screen.getByRole('button', { name: 'Create 1 role' }));
      expect(await screen.findByText('Created Ah Counter')).toBeInTheDocument();
      expect(savedAgenda()[2]).toMatchObject({ role: 'Ah Counter', rules: { green: 30, yellow: 45, red: 60 } });
      expect(screen.queryByText(/row needs a role/)).toBeNull();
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
    });

    it('reads a table of roles and names, and says what it left out', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await pasteAgenda(user, 'Timer\tRachel Adams\n1st Speaker\tSarah Chen\nIce Breaker\tEmily Brown');
      // A role is matched by its own name: "Ice Breaker" is one of the default roles, "1st Speaker" is not.
      expect(screen.getByRole('status')).toHaveTextContent(
        'Found 2 speakers. 1 needs a role: you pick it after import. 1 left out: the timer does not time that role.'
      );
      await user.click(screen.getByRole('button', { name: /^import$/i }));

      expect(await screen.findByText('Imported 2 speaker(s). 1 needs a role')).toBeInTheDocument();
      expect(savedAgenda().map((item) => [item.name, item.role, Boolean(item.rules)])).toEqual([
        ['Sarah Chen', '1st Speaker', false],
        ['Emily Brown', 'Ice Breaker', true],
      ]);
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

    it('adds nothing from a text it cannot tell the rows of, and offers each line as a speaker', async () => {
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await pasteAgenda(user, UNKNOWN_FORMAT);

      expect(screen.getByRole('status')).toHaveTextContent("We don't recognise this format.");
      expect(screen.getByRole('button', { name: /^import$/i })).toBeDisabled();
      expect(screen.queryByRole('button', { name: /upload a photo or file/i })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Add each line as a speaker' }));
      expect(await screen.findByText('Imported 3 speaker(s). 3 need a role')).toBeInTheDocument();
    });
  });

  describe('AI import (#111)', () => {
    const AI_ITEMS = [
      { name: 'John Smith', role: 'Standard Speech', roleText: 'Speech 1' },
      { name: 'Raj Patel', role: null, roleText: 'Word of the day' },
    ];
    const answer = (body, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

    it('reads a text no format matched with the cookie session, and adds it on confirm', async () => {
      setFlags({ pro: true, agenda_ai: true });
      setEntitlement({ plan: 'pro', entitled: true, source: 'subscription' });
      const fetchMock = answer({ items: AI_ITEMS, via: 'ai', provider: 'openrouter' });
      vi.stubGlobal('fetch', fetchMock);
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);

      await pasteAgenda(user, UNKNOWN_FORMAT);
      await user.click(screen.getByRole('button', { name: 'Read with AI' }));
      expect(await screen.findByRole('list', { name: 'Speakers found' })).toBeInTheDocument();

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('/api/agenda/import');
      // No bearer on the web: the session is the cookie.
      expect(init.headers.Authorization).toBeUndefined();
      expect(init.credentials).toBe('same-origin');

      await user.click(screen.getByRole('button', { name: 'Add 2 speakers' }));
      expect(await screen.findByText('Imported 2 speaker(s). 1 needs a role')).toBeInTheDocument();
      expect(savedAgenda()).toMatchObject([
        { name: 'John Smith', role: 'Standard Speech' },
        { name: 'Raj Patel', role: 'Word of the day' },
      ]);
    });

    it('opens the account page beside the timer for a free plan, and keeps the pasted text', async () => {
      setFlags({ pro: true, agenda_ai: true });
      setEntitlement({ plan: 'free', entitled: false });
      const opened = vi.fn();
      vi.stubGlobal('open', opened);
      const user = userEvent.setup();
      renderWithProviders(<AgendaTab />);
      await pasteAgenda(user, UNKNOWN_FORMAT);

      await user.click(screen.getByRole('button', { name: 'Upload a photo or file (Pro)' }));

      // A new tab: going to /account in this one would unmount the timer.
      expect(opened).toHaveBeenCalledWith('/account', '_blank', 'noopener');
      expect(screen.getByRole('textbox', { name: 'Agenda text' })).toHaveValue(UNKNOWN_FORMAT);
    });
  });

  describe('switching to live tab', () => {
    it('calls onSwitchToLive when a speaker item is clicked', async () => {
      const user = userEvent.setup();
      const onSwitchToLive = vi.fn();
      renderWithProviders(<AgendaTab onSwitchToLive={onSwitchToLive} />);

      // Add a speaker first
      await user.click(screen.getByRole('button', { name: /add item/i }));
      await user.type(screen.getByPlaceholderText(/enter speaker name/i), 'Eve');
      await user.click(screen.getByRole('button', { name: /^add$/i }));

      await waitFor(() => {
        expect(screen.getByText('Eve')).toBeInTheDocument();
      });

      // Click the speaker row to load into live tab
      await user.click(screen.getByText('Eve'));

      expect(onSwitchToLive).toHaveBeenCalledTimes(1);
    });
  });
});
