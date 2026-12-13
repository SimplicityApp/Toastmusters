import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../context/ToastContext';
import { TimerProvider } from '../context/TimerContext';
import EditRulesModal from './EditRulesModal';
import { trackEvent } from '../utils/posthog';
import {
  CLUB_STORAGE_KEY,
  CLUB_PRESETS_STORAGE_KEY,
  PRESET_SOURCE_STORAGE_KEY,
  loadHiddenBuiltinRoles,
  loadRoleOrder,
  loadRoleRules,
  loadClubPresets,
  resetClubForTests,
  resetEntitlementForTests,
  setEntitlement,
  setFlags,
} from '@toastmaster-timer/shared';

/**
 * Editing while the club's list is showing.
 *
 * The contract this file holds: cancelling the confirmation writes absolutely
 * nothing, and confirming copies the club's list into this device's own before
 * the edit lands on it.
 */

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
vi.mock('../utils/zoomIdentity', () => ({ getSessionToken: vi.fn(() => 'session-token') }));
// The real dialog loads Stripe's prices; here it only has to open and close.
vi.mock('./UpgradeModal', () => ({
  default: ({ onClose, source }) => (
    <div role="dialog" aria-label="Upgrade to Pro" data-source={source}>
      <button type="button" onClick={onClose}>
        Close upgrade
      </button>
    </div>
  ),
}));

const CLUB_RULES = {
  'Standard Speech': { green: 300, yellow: 360, red: 420, graceAfterRed: 30 },
  'Contest Speech': { green: 111, yellow: 222, red: 333, graceAfterRed: 30 },
};

const clubState = (over = {}) => ({
  ver: 1,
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
  ...over,
});

function joinClub({ role = null, presets = { rules: CLUB_RULES, order: ['Contest Speech'], hiddenBuiltins: ['Ice Breaker'], publishedBy: 'buyer-uid', publishedAt: 1_700_000_000_000 } } = {}) {
  localStorage.setItem(
    CLUB_STORAGE_KEY,
    JSON.stringify({ uid: 'u-1', lastRefreshAt: Date.now(), ...clubState({ role }) })
  );
  if (presets) localStorage.setItem(CLUB_PRESETS_STORAGE_KEY, JSON.stringify(presets));
  resetClubForTests();
}

function renderModal() {
  const onClose = vi.fn();
  const ui = (isOpen) => (
    <ToastProvider>
      <TimerProvider>
        <EditRulesModal isOpen={isOpen} onClose={onClose} />
      </TimerProvider>
    </ToastProvider>
  );
  const view = render(ui(true));
  // Close and open again, as the panel does, to see what the editor starts from.
  const reopen = () => {
    view.rerender(ui(false));
    view.rerender(ui(true));
  };
  return { onClose, reopen };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetClubForTests();
  resetEntitlementForTests();
  // Club features need Pro released (clubFeaturesOn).
  setFlags({ pro: true });
  global.fetch = vi.fn();
});

// ---------------------------------------------------------------------------

describe('a device running the club\'s list', () => {
  it('names the club and shows its rules, not the built-in defaults', () => {
    joinClub();
    renderModal();

    expect(screen.getByText(/Downtown Speakers presets/)).toBeInTheDocument();
    // The admin removed Ice Breaker, so it is not on offer at all.
    expect(screen.queryByRole('heading', { name: 'Ice Breaker' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Contest Speech' })).toBeInTheDocument();
  });

  // Nothing at all is written, and the modal stays open with the edit on
  // screen so it can be finished or abandoned.
  it('writes nothing when the fork confirmation is cancelled', async () => {
    const user = userEvent.setup();
    joinClub();
    renderModal();

    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText(/Make your own copy\?/)).toBeInTheDocument();

    // The confirmation renders after the editor, so its Cancel is the last one.
    const cancels = screen.getAllByRole('button', { name: 'Cancel' });
    await user.click(cancels[cancels.length - 1]);

    await waitFor(() => expect(screen.queryByText(/Make your own copy\?/)).not.toBeInTheDocument());
    expect(loadRoleRules()).toBeNull();
    expect(localStorage.getItem(PRESET_SOURCE_STORAGE_KEY)).toBeNull();
    expect(screen.getByRole('heading', { name: 'Edit Timing Rules' })).toBeInTheDocument();
  });

  it('forks the club\'s list on confirm, then applies the edit to the copy', async () => {
    const user = userEvent.setup();
    joinClub();
    const { onClose } = renderModal();

    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await user.click(await screen.findByRole('button', { name: 'Make my copy' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // The copy carries the club's values, so the starting point is the club's
    // list rather than the factory defaults.
    expect(loadRoleRules()['Contest Speech']).toEqual(CLUB_RULES['Contest Speech']);
    expect(localStorage.getItem(PRESET_SOURCE_STORAGE_KEY)).toBe('personal');
    // The club's published list is untouched and one tap away.
    expect(loadClubPresets().rules).toEqual(CLUB_RULES);
    expect(trackEvent).toHaveBeenCalledWith('club_presets_forked', { surface: 'zoom', club_id: 'club-1' });
  });

  it('moves between the two lists without losing either', async () => {
    const user = userEvent.setup();
    localStorage.setItem('toastmaster_role_rules', JSON.stringify({ 'Standard Speech': { green: 10, yellow: 20, red: 30 } }));
    joinClub();
    renderModal();

    // A device with its own presets opens on them.
    expect(screen.getByText(/^My presets$/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Downtown Speakers' }));
    expect(await screen.findByText(/Downtown Speakers presets/)).toBeInTheDocument();
    expect(localStorage.getItem(PRESET_SOURCE_STORAGE_KEY)).toBe('club');
    // Their own list was never written over.
    expect(loadRoleRules()).toEqual({ 'Standard Speech': { green: 10, yellow: 20, red: 30 } });
  });

  it('clears the personal copy on "Reset to club"', async () => {
    const user = userEvent.setup();
    localStorage.setItem('toastmaster_role_rules', JSON.stringify({ 'Standard Speech': { green: 10, yellow: 20, red: 30 } }));
    joinClub();
    renderModal();

    await user.click(screen.getByRole('button', { name: 'Reset to club' }));

    expect(await screen.findByText(/Downtown Speakers presets/)).toBeInTheDocument();
    expect(loadRoleRules()).toEqual({});
    expect(trackEvent).toHaveBeenCalledWith('club_presets_reset', { surface: 'zoom', club_id: 'club-1' });
  });
});

describe('the publish panel', () => {
  it('is hidden from a timer who only holds the code', () => {
    joinClub({ role: 'member' });
    renderModal();

    expect(screen.queryByRole('button', { name: /share with my club/i })).not.toBeInTheDocument();
  });

  it('shares the list on screen, and takes the answer as the club\'s new list', async () => {
    const user = userEvent.setup();
    joinClub({ role: 'admin' });
    const published = { rules: CLUB_RULES, order: ['Contest Speech'], hiddenBuiltins: ['Ice Breaker'], publishedBy: 'me', publishedAt: 1 };
    global.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ver: 2, presets: published }) });

    renderModal();
    await user.click(screen.getByRole('button', { name: /share with my club/i }));

    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    const [path, init] = global.fetch.mock.calls[0];
    expect(path).toBe('/api/club/presets');
    // The Zoom session is the credential; nothing club-shaped rides along.
    expect(init.headers.Authorization).toBe('Bearer session-token');
    expect(init.headers).not.toHaveProperty('X-Club');

    const sent = JSON.parse(init.body);
    expect(sent.rules['Contest Speech']).toEqual(CLUB_RULES['Contest Speech']);
    // A built-in missing from the list is one the officer removed, and every
    // device in the club has to stop offering it.
    expect(sent.hiddenBuiltins).toContain('Ice Breaker');

    await waitFor(() =>
      expect(trackEvent).toHaveBeenCalledWith(
        'club_presets_published',
        expect.objectContaining({ surface: 'zoom', club_id: 'club-1', role: 'admin' })
      )
    );
  });

  it('says who may publish when the server refuses', async () => {
    const user = userEvent.setup();
    joinClub({ role: 'admin' });
    global.fetch.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: 'forbidden' }) });

    renderModal();
    await user.click(screen.getByRole('button', { name: /share with my club/i }));

    expect(await screen.findByText(/Only a club admin or editor can share presets\./)).toBeInTheDocument();
  });
});

describe('a device with no club', () => {
  it('shows neither the banner nor the publish panel, and saves without asking', async () => {
    const user = userEvent.setup();
    const { onClose } = renderModal();

    expect(screen.queryByText(/presets$/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /share with my club/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.queryByText(/Make your own copy\?/)).not.toBeInTheDocument();
  });
});

// Sharing timings with a club is Pro (owner, 2026-12-09: free users see what
// Pro has, locked): a free user with no club sees it, locked, with See Pro.
describe('the club sharing offer', () => {
  const offer = () => screen.queryByTestId('rules-club-locked');

  it('shows a free user with no club the locked offer', () => {
    setEntitlement({ plan: 'free' });
    renderModal();
    expect(offer()).toHaveTextContent('Share these timings with your club');
    expect(offer()).toHaveAttribute('data-locked', 'true');
    expect(screen.getByRole('button', { name: 'See Pro' })).toBeInTheDocument();
  });

  it.each([
    ['a Pro plan', () => setEntitlement({ plan: 'pro', entitled: true, source: 'subscription' })],
    ['a plan not known yet', () => {}],
    ['pro still dark', () => {
      setEntitlement({ plan: 'free' });
      setFlags({ pro: false });
    }],
    ['a club device', () => {
      setEntitlement({ plan: 'pro', entitled: true, source: 'club' });
      joinClub();
    }],
  ])('does not show it to %s', (_, seed) => {
    seed();
    renderModal();
    expect(offer()).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Bulk edit roles (#241): the roles as text, applied to the editor's draft.

// Every role the editor lists, in its order, grace only where it is not the
// role's default (AC-2). Custom's 0:15 is its own default as a built-in, so
// no grace is written for it.
const PREFILL = [
  'Short Roles: 0:30 / 0:45 / 1:00',
  'Table Topics Speech: 1:00 / 1:30 / 2:00',
  'Table Topics Evaluation: 0:30 / 0:45 / 1:00',
  'Standard Speech: 5:00 / 6:00 / 7:00',
  'Ice Breaker: 4:00 / 5:00 / 6:00',
  'Speech Evaluation: 2:00 / 2:30 / 3:00',
  'General Evaluation: 3:00 / 4:00 / 5:00',
  'Custom: 0:30 / 0:45 / 1:00',
  '',
].join('\n');

const bulkDialog = () => screen.getByRole('dialog', { name: 'Bulk edit roles' });
const box = () => within(bulkDialog()).getByRole('textbox', { name: 'Roles as text' });

async function openBulk(user) {
  await user.click(screen.getByRole('button', { name: 'Bulk edit roles' }));
  return bulkDialog();
}

/** Type over the whole box at once: one change, as a paste would be. */
const setText = (text) => fireEvent.change(box(), { target: { value: text } });

const roleEvents = (name) => trackEvent.mock.calls.filter(([event]) => event === name);
const importRequests = () => global.fetch.mock.calls.filter(([url]) => String(url).includes('/api/roles/import'));

/** Take Ice Breaker out with a bulk edit: ticked and applied, so it waits in the draft for Save. */
async function takeOutIceBreaker(user) {
  await openBulk(user);
  setText(PREFILL.replace('Ice Breaker: 4:00 / 5:00 / 6:00\n', ''));
  await user.click(within(bulkDialog()).getByRole('button', { name: 'Review changes' }));
  await user.click(screen.getByRole('checkbox', { name: 'Remove Ice Breaker' }));
  await user.click(within(bulkDialog()).getByRole('button', { name: 'Apply 1 change' }));
  expect(screen.queryByRole('heading', { name: 'Ice Breaker' })).toBeNull();
}

describe('Bulk edit roles', () => {
  it('sits next to Add role and opens on every role the editor lists, in its order', async () => {
    const user = userEvent.setup();
    renderModal();

    const button = screen.getByRole('button', { name: 'Bulk edit roles' });
    expect(button.parentElement).toBe(screen.getByRole('button', { name: 'Add role' }).parentElement);

    await openBulk(user);
    expect(box()).toHaveValue(PREFILL);
    expect(within(bulkDialog()).getByRole('status')).toHaveTextContent('8 roles in the format.');
    expect(trackEvent).toHaveBeenCalledWith('roles_bulk_edit_opened', { surface: 'zoom', look: 'today', roles: 8 });
  });

  it('opens on the list on screen, with a new row by its typed name', async () => {
    const user = userEvent.setup();
    renderModal();

    await user.click(screen.getByRole('button', { name: 'Add role' }));
    fireEvent.change(screen.getByPlaceholderText('Role name'), { target: { value: 'Ah Counter' } });
    await openBulk(user);

    // A new row starts on the Custom defaults, grace 0:15 included.
    expect(box()).toHaveValue(`${PREFILL}Ah Counter: 0:30 / 0:45 / 1:00 + 0:15\n`);
  });

  it('says "No changes" for the box as it opened, and Done applies nothing (AC-3)', async () => {
    const user = userEvent.setup();
    const { onClose } = renderModal();

    await openBulk(user);
    await user.click(within(bulkDialog()).getByRole('button', { name: 'Review changes' }));
    expect(screen.getByTestId('roles-bulk-summary')).toHaveTextContent(/^No changes$/);

    await user.click(within(bulkDialog()).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog', { name: 'Bulk edit roles' })).toBeNull();
    expect(roleEvents('roles_bulk_edit_applied')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(loadRoleRules()).toBeNull();
    expect(roleEvents('rules_edited')).toHaveLength(0);
    expect(roleEvents('role_added')).toHaveLength(0);
  });

  it('reads the format on the device, puts the change in the rows, and stores it only on Save (AC-4, AC-14)', async () => {
    const user = userEvent.setup();
    const { onClose } = renderModal();

    await openBulk(user);
    setText(PREFILL.replace('Standard Speech: 5:00 / 6:00 / 7:00', 'Standard Speech: 5:00 / 6:00 / 8:00') + 'Ah Counter: 1–2 min\n');
    expect(within(bulkDialog()).getByRole('status')).toHaveTextContent('9 roles in the format.');

    await user.click(within(bulkDialog()).getByRole('button', { name: 'Review changes' }));
    expect(screen.getByTestId('roles-bulk-summary')).toHaveTextContent('1 added · 1 changed · 7 unchanged');
    expect(screen.getByRole('checkbox', { name: 'Add Ah Counter' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Change Standard Speech' })).toBeChecked();

    await user.click(within(bulkDialog()).getByRole('button', { name: 'Apply 2 changes' }));
    expect(screen.queryByRole('dialog', { name: 'Bulk edit roles' })).toBeNull();

    // In the editor as if typed there: a new unsaved row, and nothing stored yet.
    expect(screen.getByDisplayValue('Ah Counter')).toBeInTheDocument();
    expect(loadRoleRules()).toBeNull();
    // Read on the device: no request at all.
    expect(global.fetch).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    const stored = loadRoleRules();
    // A range is green at the low end, red at the high end, yellow halfway (AC-9).
    expect(stored['Ah Counter']).toEqual({ green: 60, yellow: 90, red: 120, graceAfterRed: 30 });
    expect(stored['Standard Speech']).toMatchObject({ green: 300, yellow: 360, red: 480 });
    expect(trackEvent).toHaveBeenCalledWith('role_added', { role: 'Ah Counter', rules: { green: 60, yellow: 90, red: 120, graceAfterRed: 30 } });
    expect(trackEvent).toHaveBeenCalledWith('rules_edited', expect.objectContaining({ role: 'Standard Speech' }));

    // Counts and kinds only: no role name reaches analytics from the dialog.
    expect(trackEvent).toHaveBeenCalledWith('roles_bulk_edit_read', {
      surface: 'zoom',
      via: 'format',
      input: 'text',
      provider: null,
      outcome: 'ok',
      rows: 9,
    });
    expect(trackEvent).toHaveBeenCalledWith('roles_bulk_edit_applied', { surface: 'zoom', added: 1, changed: 1, removed: 0, unticked: 0 });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('holds back a line with bad times, with the reason, until it is fixed (AC-5)', async () => {
    const user = userEvent.setup();
    renderModal();

    await openBulk(user);
    setText('Standard Speech: 5:00 / 4:00 / 7:00\n');
    expect(within(bulkDialog()).getByRole('status')).toHaveTextContent('Fix the highlighted lines to go on.');
    expect(screen.getByTestId('roles-bulk-problems')).toHaveTextContent('Line 1: Standard Speech: 5:00 / 4:00 / 7:00');
    expect(screen.getByTestId('roles-bulk-problems')).toHaveTextContent('Yellow must be after green.');
    expect(within(bulkDialog()).getByRole('button', { name: 'Review changes' })).toBeDisabled();
  });

  it('takes a role out only when its row is ticked, and removes it only on Save (AC-7, AC-14)', async () => {
    const user = userEvent.setup();
    const { onClose } = renderModal();

    await openBulk(user);
    setText(PREFILL.replace('Ice Breaker: 4:00 / 5:00 / 6:00\n', ''));
    await user.click(within(bulkDialog()).getByRole('button', { name: 'Review changes' }));
    expect(screen.getByTestId('roles-bulk-summary')).toHaveTextContent('1 removed · 7 unchanged');

    // A partial list pasted over the box must not delete the rest by accident.
    const remove = screen.getByRole('checkbox', { name: 'Remove Ice Breaker' });
    expect(remove).not.toBeChecked();
    expect(within(bulkDialog()).getByRole('button', { name: 'Apply 0 changes' })).toBeDisabled();

    await user.click(remove);
    await user.click(within(bulkDialog()).getByRole('button', { name: 'Apply 1 change' }));

    expect(screen.queryByRole('heading', { name: 'Ice Breaker' })).toBeNull();
    expect(loadHiddenBuiltinRoles()).not.toContain('Ice Breaker');

    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // A removed built-in is hidden, as the Remove button hides it.
    expect(loadHiddenBuiltinRoles()).toContain('Ice Breaker');
    expect(trackEvent).toHaveBeenCalledWith('roles_bulk_edit_applied', { surface: 'zoom', added: 0, changed: 0, removed: 1, unticked: 0 });
  });

  it('stores nothing when the rules are closed without Save after an apply (AC-14)', async () => {
    const user = userEvent.setup();
    const { onClose, reopen } = renderModal();

    await openBulk(user);
    setText(PREFILL.replace('Ice Breaker: 4:00 / 5:00 / 6:00\n', '') + 'Ah Counter: 1:00 / 1:30 / 2:00\n');
    await user.click(within(bulkDialog()).getByRole('button', { name: 'Review changes' }));
    await user.click(screen.getByRole('checkbox', { name: 'Remove Ice Breaker' }));
    await user.click(within(bulkDialog()).getByRole('button', { name: 'Apply 2 changes' }));
    expect(screen.queryByRole('heading', { name: 'Ice Breaker' })).toBeNull();

    // The rules modal's own Cancel (the dialog's is gone with it).
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(loadRoleRules()).toBeNull();
    expect(loadHiddenBuiltinRoles()).not.toContain('Ice Breaker');

    reopen();
    expect(screen.getByRole('heading', { name: 'Ice Breaker' })).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Ah Counter')).toBeNull();
  });

  // Nothing is removed before Save, so the role a new row is named after is
  // still stored: the row brings it back rather than clashing with it.
  it('brings back a role it took out when Add role gives a new row its name, as the same role', async () => {
    const user = userEvent.setup();
    const { onClose, reopen } = renderModal();

    await takeOutIceBreaker(user);
    await user.click(screen.getByRole('button', { name: 'Add role' }));
    fireEvent.change(screen.getByPlaceholderText('Role name'), { target: { value: 'Ice Breaker' } });

    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.queryByText(/already exists/)).toBeNull();

    // Kept with the row's times: never hidden, and not added again as a role of the user's own.
    expect(loadHiddenBuiltinRoles()).not.toContain('Ice Breaker');
    expect(loadRoleRules()['Ice Breaker']).toEqual({ green: 30, yellow: 45, red: 60, graceAfterRed: 15 });
    expect(loadRoleOrder()).not.toContain('Ice Breaker');
    expect(roleEvents('role_added')).toHaveLength(0);
    expect(trackEvent).toHaveBeenCalledWith('rules_edited', expect.objectContaining({ role: 'Ice Breaker' }));

    reopen();
    expect(screen.getByRole('heading', { name: 'Ice Breaker' })).toBeInTheDocument();
  });

  it('brings back a built-in it took out on Reset All to Defaults, and Save then leaves it shown', async () => {
    const user = userEvent.setup();
    const { onClose } = renderModal();

    await takeOutIceBreaker(user);
    await user.click(screen.getByRole('button', { name: 'Reset All to Defaults' }));
    await user.click(await screen.findByRole('button', { name: 'Reset All' }));
    expect(await screen.findByRole('heading', { name: 'Ice Breaker' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    // The reset took it out of the pending removals, so Save hides nothing.
    expect(loadHiddenBuiltinRoles()).not.toContain('Ice Breaker');
    expect(loadRoleRules()['Ice Breaker']).toMatchObject({ green: 240, yellow: 300, red: 360 });
  });

  it('asks "Make your own copy?" on Save while the club\'s list is live, then edits the copy', async () => {
    const user = userEvent.setup();
    joinClub();
    const { onClose } = renderModal();

    await openBulk(user);
    // The club's own role, with the club's times; Ice Breaker, which the club removed, is not there.
    expect(box().value).toContain('Contest Speech: 1:51 / 3:42 / 5:33\n');
    expect(box().value).not.toContain('Ice Breaker');

    setText(box().value.replace('Contest Speech: 1:51 / 3:42 / 5:33', 'Contest Speech: 2:00 / 3:00 / 4:00'));
    await user.click(within(bulkDialog()).getByRole('button', { name: 'Review changes' }));
    await user.click(within(bulkDialog()).getByRole('button', { name: 'Apply 1 change' }));
    // Bulk edit never writes the club's list (AC-15): nothing is written at all yet.
    expect(loadRoleRules()).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Save Changes' }));
    await user.click(await screen.findByRole('button', { name: 'Make my copy' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    expect(loadRoleRules()['Contest Speech']).toEqual({ green: 120, yellow: 180, red: 240, graceAfterRed: 30 });
    expect(localStorage.getItem(PRESET_SOURCE_STORAGE_KEY)).toBe('personal');
    expect(loadClubPresets().rules).toEqual(CLUB_RULES);
    expect(trackEvent).toHaveBeenCalledWith('rules_edited', expect.objectContaining({ role: 'Contest Speech' }));
  });

  describe('the AI read', () => {
    const pro = () => {
      setFlags({ pro: true, roles_ai: true });
      setEntitlement({ plan: 'pro', entitled: true, source: 'subscription' });
    };

    it('reads a text in no known format for Pro, and only adds and changes (AC-8, AC-9)', async () => {
      const user = userEvent.setup();
      pro();
      global.fetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          via: 'ai',
          provider: 'workers-ai',
          roles: [
            { name: 'Ah Counter', green: 60, yellow: 90, red: 120 },
            { name: 'Grammarian', green: null, yellow: null, red: null },
          ],
        }),
      });
      renderModal();

      await openBulk(user);
      setText('Our Ah Counter speaks for 1 to 2 minutes, and the Grammarian reports at the end.');
      expect(screen.getByTestId('roles-bulk-unrecognised')).toHaveTextContent('Recommended: AI reads it for you.');
      await user.click(within(bulkDialog()).getByRole('button', { name: 'Read with AI' }));

      expect(await screen.findByTestId('roles-bulk-review')).toBeInTheDocument();
      // Nothing the text left out is taken away.
      expect(screen.getByTestId('roles-bulk-summary')).toHaveTextContent('2 added · 8 unchanged');
      // A role named with no time gets the Custom defaults, flagged to check.
      const grammarian = screen.getByRole('checkbox', { name: 'Add Grammarian' }).closest('li');
      expect(grammarian).toHaveAttribute('data-check-times', 'true');
      expect(grammarian).toHaveTextContent('Check the times');

      const [path, init] = global.fetch.mock.calls[0];
      expect(path).toBe('/api/roles/import');
      expect(init.headers.Authorization).toBe('Bearer session-token');
      const sent = JSON.parse(init.body);
      expect(sent.text).toMatch(/^Our Ah Counter/);
      // The roles on screen, for the model to reuse their spelling; Custom is no role to read.
      expect(sent.roles).toContain('Standard Speech');
      expect(sent.roles).not.toContain('Custom');

      await user.click(within(bulkDialog()).getByRole('button', { name: 'Apply 2 changes' }));
      expect(screen.getByDisplayValue('Ah Counter')).toBeInTheDocument();
      expect(screen.getByDisplayValue('Grammarian')).toBeInTheDocument();
      expect(trackEvent).toHaveBeenCalledWith('roles_bulk_edit_read', {
        surface: 'zoom',
        via: 'ai',
        input: 'text',
        provider: 'workers-ai',
        outcome: 'ok',
        rows: 2,
      });
    });

    // AC-4 where it matters: with the AI read on offer, a text in the format
    // still never leaves the device unless the user asks for the AI.
    it('reads a text in the format on the device with no request, though the AI read is offered (AC-4)', async () => {
      const user = userEvent.setup();
      pro();
      const { onClose } = renderModal();

      await openBulk(user);
      expect(within(bulkDialog()).getByRole('button', { name: 'Read it with AI' })).toBeVisible();

      setText(PREFILL.replace('Standard Speech: 5:00 / 6:00 / 7:00', 'Standard Speech: 5:00 / 6:00 / 8:00'));
      expect(within(bulkDialog()).getByRole('button', { name: 'Read it with AI' })).toBeVisible();
      await user.click(within(bulkDialog()).getByRole('button', { name: 'Review changes' }));
      expect(screen.getByTestId('roles-bulk-summary')).toHaveTextContent('1 changed · 7 unchanged');
      await user.click(within(bulkDialog()).getByRole('button', { name: 'Apply 1 change' }));

      await user.click(screen.getByRole('button', { name: 'Save Changes' }));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(loadRoleRules()['Standard Speech']).toMatchObject({ green: 300, yellow: 360, red: 480 });
      expect(trackEvent).toHaveBeenCalledWith('roles_bulk_edit_read', expect.objectContaining({ via: 'format', provider: null }));
      expect(importRequests()).toEqual([]);
    });

    it('keeps the text and says why when the read fails (AC-13)', async () => {
      const user = userEvent.setup();
      pro();
      global.fetch.mockResolvedValue({ ok: false, status: 429, json: async () => ({ error: 'daily_limit' }) });
      renderModal();

      await openBulk(user);
      setText('Ah Counter one to two minutes');
      await user.click(within(bulkDialog()).getByRole('button', { name: 'Read with AI' }));

      expect(await within(bulkDialog()).findByRole('alert')).toHaveTextContent("You've used today's AI reads. Try again tomorrow.");
      expect(box()).toHaveValue('Ah Counter one to two minutes');
    });

    it('shows the AI controls locked on a free plan, opening the upgrade over the dialog (AC-16)', async () => {
      const user = userEvent.setup();
      setFlags({ pro: true, roles_ai: true });
      setEntitlement({ plan: 'free' });
      renderModal();

      await openBulk(user);
      setText('Our Ah Counter speaks for 1 to 2 minutes.');
      expect(screen.getByTestId('roles-bulk-unrecognised')).toHaveTextContent('With Pro, AI reads a meeting guide, agenda or timing card.');

      await user.click(within(bulkDialog()).getByRole('button', { name: 'Upload a photo or file (Pro)' }));
      const upgrade = await screen.findByRole('dialog', { name: 'Upgrade to Pro' });
      expect(upgrade).toHaveAttribute('data-source', 'roles_ai');
      expect(screen.queryByRole('dialog', { name: 'Bulk edit roles' })).toBeNull();
      expect(trackEvent).toHaveBeenCalledWith('roles_ai_upgrade_opened', { surface: 'zoom' });

      // Closing the upgrade brings the dialog back with the text as it was.
      await user.click(screen.getByRole('button', { name: 'Close upgrade' }));
      expect(box()).toHaveValue('Our Ah Counter speaks for 1 to 2 minutes.');
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('shows no AI control while roles_ai is off, and the format still works (AC-17)', async () => {
      const user = userEvent.setup();
      setFlags({ pro: true, roles_ai: false });
      setEntitlement({ plan: 'pro', entitled: true, source: 'subscription' });
      renderModal();

      await openBulk(user);
      expect(within(bulkDialog()).queryByRole('button', { name: /Upload a photo or file/ })).toBeNull();
      setText('Our Ah Counter speaks for 1 to 2 minutes.');
      expect(within(bulkDialog()).queryByRole('button', { name: 'Read with AI' })).toBeNull();
      expect(within(bulkDialog()).getByRole('button', { name: 'Review changes' })).toBeDisabled();

      setText('Ah Counter: 1:00 / 1:30 / 2:00\n');
      expect(within(bulkDialog()).getByRole('button', { name: 'Review changes' })).toBeEnabled();
    });
  });
});
