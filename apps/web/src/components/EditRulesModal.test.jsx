import { useState } from 'react';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  CLUB_STORAGE_KEY,
  CLUB_PRESETS_STORAGE_KEY,
  PRESET_SOURCE_STORAGE_KEY,
  getDefaultGraceAfterRed,
  loadClubPresets,
  loadHiddenBuiltinRoles,
  loadRoleOrder,
  loadRoleRules,
  resetClubForTests,
  resetEntitlementForTests,
  resetFlagsForTests,
  setEntitlement,
  setFlags,
} from '@toastmaster-timer/shared';
import EditRulesModal from './EditRulesModal';
import { renderWithProviders } from '../test/helpers';
import { trackEvent } from '../utils/posthog';

/**
 * Bulk edit roles in the web app's rules editor (#241). The dialog itself is
 * tested in packages/ui/RolesBulkEdit.test.jsx; this file holds what the web
 * editor does with it: the box opens on the roles the editor lists, an
 * applied review lands in the draft as if made by hand, and only Save stores
 * it, behind the club list's fork confirmation like every other edit.
 */

// The editor's roles with nothing saved: the built-ins in their order. Custom's
// grace (0:15) is its own default as a built-in, so it is not written.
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

const PROSE = 'Our Ah Counter has a minute or two, and the Grammarian two to three minutes.';

/**
 * The rules editor as LiveTab hosts it: mounted only while shown, so closing
 * it drops the draft, and a reopen starts from what is stored.
 */
function Host({ onClose = () => {} }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open rules</button>
      {open && <EditRulesModal isOpen onClose={() => { onClose(); setOpen(false); }} />}
    </>
  );
}

function renderEditor() {
  const onClose = vi.fn();
  renderWithProviders(<Host onClose={onClose} />);
  return { onClose };
}

const openBulk = (user) => user.click(screen.getByRole('button', { name: 'Bulk edit roles' }));
const bulkDialog = () => screen.getByRole('dialog', { name: 'Bulk edit roles' });
const queryBulkDialog = () => screen.queryByRole('dialog', { name: 'Bulk edit roles' });
const box = () => within(bulkDialog()).getByRole('textbox', { name: 'Roles as text' });
const setText = (text) => fireEvent.change(box(), { target: { value: text } });
const inBulk = (name) => within(bulkDialog()).getByRole('button', { name });
const summary = () => within(bulkDialog()).getByTestId('roles-bulk-summary').textContent;
const roleRequests = () => global.fetch.mock.calls.filter(([url]) => String(url).includes('/api/roles/import'));
const tracked = (event) => trackEvent.mock.calls.filter(([name]) => name === event).map(([, props]) => props);

const CLUB_RULES = {
  'Standard Speech': { green: 300, yellow: 360, red: 420, graceAfterRed: 30 },
  'Contest Speech': { green: 111, yellow: 222, red: 333, graceAfterRed: 30 },
};

function joinClub() {
  localStorage.setItem(
    CLUB_STORAGE_KEY,
    JSON.stringify({
      ver: 1,
      uid: 'u-1',
      lastRefreshAt: Date.now(),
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
    JSON.stringify({ rules: CLUB_RULES, order: ['Contest Speech'], hiddenBuiltins: [], publishedBy: 'buyer-uid', publishedAt: 1_700_000_000_000 })
  );
  resetClubForTests();
}

beforeEach(() => {
  vi.clearAllMocks();
  resetClubForTests();
  resetFlagsForTests();
  resetEntitlementForTests();
  // Nothing in the simple format may reach the network; a call is recorded, never answered.
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Bulk edit roles (#241)', () => {
  it('sits next to Add role', () => {
    renderEditor();
    const add = screen.getByRole('button', { name: 'Add role' });
    expect(screen.getByRole('button', { name: 'Bulk edit roles' }).parentElement).toBe(add.parentElement);
  });

  it('opens on every role the editor lists, in its order, in the simple format', async () => {
    const user = userEvent.setup();
    renderEditor();

    await openBulk(user);

    expect(box()).toHaveValue(PREFILL);
    expect(within(bulkDialog()).getByRole('status')).toHaveTextContent('8 roles in the format.');
    expect(tracked('roles_bulk_edit_opened')).toEqual([{ surface: 'web', roles: 8 }]);
  });

  it('writes a saved role\'s own grace and an unsaved row by the name typed in it', async () => {
    const user = userEvent.setup();
    localStorage.setItem('toastmaster_role_rules', JSON.stringify({ Grammarian: { green: 60, yellow: 90, red: 120, graceAfterRed: 45 } }));
    renderEditor();
    await user.click(screen.getByRole('button', { name: 'Add role' }));

    await openBulk(user);

    expect(box().value).toBe(`${PREFILL}Grammarian: 1:00 / 1:30 / 2:00 + 0:45\nNew role: 0:30 / 0:45 / 1:00 + 0:15\n`);
  });

  it('says "No changes" for the text as it opened, and writes nothing', async () => {
    const user = userEvent.setup();
    const { onClose } = renderEditor();
    await openBulk(user);

    await user.click(inBulk('Review changes'));
    expect(summary()).toBe('No changes');
    await user.click(inBulk('Done'));

    expect(queryBulkDialog()).not.toBeInTheDocument();
    expect(tracked('roles_bulk_edit_applied')).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
    expect(loadRoleRules()).toBeNull();
  });

  it('puts a simple-format edit in the draft with no request, and stores it only on Save', async () => {
    const user = userEvent.setup();
    const { onClose } = renderEditor();
    await openBulk(user);

    setText(`${PREFILL.replace('Standard Speech: 5:00 / 6:00 / 7:00', 'Standard Speech: 4:00 / 5:00 / 6:00')}Ah Counter: 1–2 min\n`);
    await user.click(inBulk('Review changes'));
    expect(summary()).toBe('1 added · 1 changed · 7 unchanged');
    await user.click(inBulk('Apply 2 changes'));

    // Back in the editor: the new role is an unsaved row, and nothing is stored yet.
    expect(queryBulkDialog()).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('Ah Counter')).toBeInTheDocument();
    expect(loadRoleRules()).toBeNull();
    expect(roleRequests()).toEqual([]);
    expect(tracked('roles_bulk_edit_read')).toEqual([{ surface: 'web', via: 'format', input: 'text', provider: null, outcome: 'ok', rows: 9 }]);
    expect(tracked('roles_bulk_edit_applied')).toEqual([{ surface: 'web', added: 1, changed: 1, removed: 0, unticked: 0 }]);

    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const saved = loadRoleRules();
    expect(saved['Standard Speech']).toEqual({ green: 240, yellow: 300, red: 360, graceAfterRed: 30 });
    expect(saved['Ah Counter']).toEqual({ green: 60, yellow: 90, red: 120, graceAfterRed: getDefaultGraceAfterRed('Ah Counter') });
    // As if made by hand: the editor's own events fire on Save.
    expect(trackEvent).toHaveBeenCalledWith('role_added', expect.objectContaining({ role: 'Ah Counter' }));
    expect(trackEvent).toHaveBeenCalledWith('rules_edited', expect.objectContaining({ role: 'Standard Speech' }));
    expect(roleRequests()).toEqual([]);
  });

  it('starts a removal unticked, and hides a removed built-in only on Save', async () => {
    const user = userEvent.setup();
    const { onClose } = renderEditor();
    await openBulk(user);

    setText(PREFILL.replace('Ice Breaker: 4:00 / 5:00 / 6:00\n', ''));
    await user.click(inBulk('Review changes'));
    expect(summary()).toBe('1 removed · 7 unchanged');
    const remove = within(bulkDialog()).getByRole('checkbox', { name: 'Remove Ice Breaker' });
    expect(remove).not.toBeChecked();
    expect(inBulk('Apply 0 changes')).toBeDisabled();

    await user.click(remove);
    await user.click(inBulk('Apply 1 change'));

    expect(screen.queryByRole('heading', { name: 'Ice Breaker' })).not.toBeInTheDocument();
    expect(loadHiddenBuiltinRoles()).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(loadHiddenBuiltinRoles()).toEqual(['Ice Breaker']);
  });

  it('changes nothing when the editor is closed without Save', async () => {
    const user = userEvent.setup();
    renderEditor();
    await openBulk(user);

    setText(`${PREFILL.replace('Ice Breaker: 4:00 / 5:00 / 6:00\n', '')}Ah Counter: 1:00 / 1:30 / 2:00\n`);
    await user.click(inBulk('Review changes'));
    await user.click(within(bulkDialog()).getByRole('checkbox', { name: 'Remove Ice Breaker' }));
    await user.click(inBulk('Apply 2 changes'));
    expect(screen.queryByRole('heading', { name: 'Ice Breaker' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Open rules' }));

    expect(screen.getByRole('heading', { name: 'Ice Breaker' })).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Ah Counter')).not.toBeInTheDocument();
    expect(loadRoleRules()).toBeNull();
    expect(loadHiddenBuiltinRoles()).toEqual([]);
  });

  // Nothing is removed before Save, so the role a new row is named after is
  // still stored: the row brings it back rather than clashing with it.
  it('brings back a role it took out when Add role gives a new row its name, as the same role', async () => {
    const user = userEvent.setup();
    const { onClose } = renderEditor();
    await openBulk(user);

    setText(PREFILL.replace('Ice Breaker: 4:00 / 5:00 / 6:00\n', ''));
    await user.click(inBulk('Review changes'));
    await user.click(within(bulkDialog()).getByRole('checkbox', { name: 'Remove Ice Breaker' }));
    await user.click(inBulk('Apply 1 change'));
    expect(screen.queryByRole('heading', { name: 'Ice Breaker' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add role' }));
    fireEvent.change(screen.getByDisplayValue('New role'), { target: { value: 'Ice Breaker' } });
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.queryByText(/already exists/)).not.toBeInTheDocument();
    // Kept with the row's times: never hidden, and not added again as a role of the user's own.
    expect(loadHiddenBuiltinRoles()).toEqual([]);
    expect(loadRoleRules()['Ice Breaker']).toEqual({ green: 30, yellow: 45, red: 60, graceAfterRed: 15 });
    expect(loadRoleOrder()).not.toContain('Ice Breaker');
    expect(tracked('role_added')).toEqual([]);
    expect(tracked('rules_edited')).toEqual([{ role: 'Ice Breaker', rules: { green: 30, yellow: 45, red: 60, graceAfterRed: 15 } }]);

    await user.click(screen.getByRole('button', { name: 'Open rules' }));
    expect(screen.getByRole('heading', { name: 'Ice Breaker' })).toBeInTheDocument();
  });

  it('applies nothing when the dialog is closed before Apply', async () => {
    const user = userEvent.setup();
    renderEditor();
    await openBulk(user);
    setText(`${PREFILL}Ah Counter: 1:00 / 1:30 / 2:00\n`);

    await user.click(screen.getByRole('button', { name: 'Close bulk edit' }));

    expect(queryBulkDialog()).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('Ah Counter')).not.toBeInTheDocument();
    // Opened again, it starts from the editor, not from the abandoned text.
    await openBulk(user);
    expect(box()).toHaveValue(PREFILL);
  });

  it('disables Review changes while a line has an error, and says why', async () => {
    const user = userEvent.setup();
    renderEditor();
    await openBulk(user);

    setText('Standard Speech: 6:00 / 5:00 / 7:00\n');

    expect(within(bulkDialog()).getByRole('status')).toHaveTextContent('Fix the highlighted lines to go on.');
    expect(within(bulkDialog()).getByTestId('roles-bulk-problems')).toHaveTextContent('Yellow must be after green.');
    expect(inBulk('Review changes')).toBeDisabled();
  });

  describe('on a device running the club\'s list', () => {
    beforeEach(() => {
      // Club features need Pro released.
      setFlags({ pro: true });
    });

    it('asks "Make your own copy?" on Save, and a cancel removes nothing', async () => {
      const user = userEvent.setup();
      joinClub();
      const { onClose } = renderEditor();
      await openBulk(user);
      expect(box()).toHaveValue('Standard Speech: 5:00 / 6:00 / 7:00\nContest Speech: 1:51 / 3:42 / 5:33\n');

      setText('Standard Speech: 5:00 / 6:00 / 7:00\n');
      await user.click(inBulk('Review changes'));
      await user.click(within(bulkDialog()).getByRole('checkbox', { name: 'Remove Contest Speech' }));
      await user.click(inBulk('Apply 1 change'));

      await user.click(screen.getByRole('button', { name: 'Save Changes' }));
      expect(await screen.findByText(/Make your own copy\?/)).toBeInTheDocument();
      // The confirmation renders after the editor, so its Cancel is the last one.
      const cancels = screen.getAllByRole('button', { name: 'Cancel' });
      await user.click(cancels[cancels.length - 1]);

      await waitFor(() => expect(screen.queryByText(/Make your own copy\?/)).not.toBeInTheDocument());
      expect(loadRoleRules()).toBeNull();
      expect(localStorage.getItem(PRESET_SOURCE_STORAGE_KEY)).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      // The draft is still on screen, to save or abandon.
      expect(screen.queryByRole('heading', { name: 'Contest Speech' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Save Changes' }));
      await user.click(await screen.findByRole('button', { name: 'Make my copy' }));

      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(localStorage.getItem(PRESET_SOURCE_STORAGE_KEY)).toBe('personal');
      expect(loadRoleRules()).not.toHaveProperty('Contest Speech');
      // Bulk edit never writes the club's list (AC-15).
      expect(loadClubPresets().rules).toEqual(CLUB_RULES);
    });
  });

  describe('reading with AI', () => {
    const answer = (body, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

    it('shows no AI control while the flags are off, and the format still works', async () => {
      const user = userEvent.setup();
      renderEditor();
      await openBulk(user);

      expect(within(bulkDialog()).queryByRole('button', { name: /upload a photo or file/i })).not.toBeInTheDocument();
      setText(PROSE);
      expect(within(bulkDialog()).getByTestId('roles-bulk-unrecognised')).not.toHaveTextContent('See Pro');
      expect(within(bulkDialog()).queryByRole('button', { name: 'Read with AI' })).not.toBeInTheDocument();
      expect(inBulk('Review changes')).toBeDisabled();
    });

    it('reads prose with the cookie session, and the roles found go through review into the draft', async () => {
      setFlags({ pro: true, roles_ai: true });
      setEntitlement({ plan: 'pro', entitled: true, source: 'subscription' });
      const fetchMock = answer({
        via: 'ai',
        provider: 'workers-ai',
        roles: [
          { name: 'Ah Counter', green: 60, yellow: 90, red: 120 },
          { name: 'Grammarian', green: null, yellow: null, red: null },
        ],
      });
      vi.stubGlobal('fetch', fetchMock);
      const user = userEvent.setup();
      const { onClose } = renderEditor();
      await openBulk(user);

      setText(PROSE);
      await user.click(inBulk('Read with AI'));
      expect(await within(bulkDialog()).findByTestId('roles-bulk-review')).toBeInTheDocument();

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('/api/roles/import');
      // No bearer on the web: the session is the cookie.
      expect(init.headers?.Authorization).toBeUndefined();
      expect(init.credentials).toBe('same-origin');
      const sent = JSON.parse(init.body);
      expect(sent.text).toBe(PROSE);
      // The editor's names, for the model to reuse; Custom is not a role a text names.
      expect(sent.roles).toContain('Standard Speech');
      expect(sent.roles).not.toContain('Custom');

      // The AI never proposes a removal; a role it gave no time is flagged.
      expect(summary()).toBe('2 added · 8 unchanged');
      expect(within(bulkDialog()).getByRole('checkbox', { name: 'Add Grammarian' }).closest('li')).toHaveAttribute('data-check-times', 'true');
      await user.click(inBulk('Apply 2 changes'));

      expect(screen.getByDisplayValue('Ah Counter')).toBeInTheDocument();
      expect(screen.getByDisplayValue('Grammarian')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Save Changes' }));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(loadRoleRules()['Ah Counter']).toMatchObject({ green: 60, yellow: 90, red: 120 });
      expect(tracked('roles_bulk_edit_read')).toEqual([{ surface: 'web', via: 'ai', input: 'text', provider: 'workers-ai', outcome: 'ok', rows: 2 }]);
    });

    // AC-4 where it matters: with the AI read on offer, a text in the simple
    // format still never leaves the device unless the user asks for the AI.
    it('reads a text in the simple format on the device with no request, though the AI read is offered', async () => {
      setFlags({ pro: true, roles_ai: true });
      setEntitlement({ plan: 'pro', entitled: true, source: 'subscription' });
      const user = userEvent.setup();
      const { onClose } = renderEditor();
      await openBulk(user);
      expect(inBulk('Read it with AI')).toBeVisible();

      setText(PREFILL.replace('Standard Speech: 5:00 / 6:00 / 7:00', 'Standard Speech: 4:00 / 5:00 / 6:00'));
      expect(inBulk('Read it with AI')).toBeVisible();
      await user.click(inBulk('Review changes'));
      expect(summary()).toBe('1 changed · 7 unchanged');
      await user.click(inBulk('Apply 1 change'));

      await user.click(screen.getByRole('button', { name: 'Save Changes' }));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(loadRoleRules()['Standard Speech']).toEqual({ green: 240, yellow: 300, red: 360, graceAfterRed: 30 });
      expect(tracked('roles_bulk_edit_read')).toEqual([{ surface: 'web', via: 'format', input: 'text', provider: null, outcome: 'ok', rows: 8 }]);
      expect(roleRequests()).toEqual([]);
    });

    it('keeps the text and says why when the read fails', async () => {
      setFlags({ pro: true, roles_ai: true });
      setEntitlement({ plan: 'pro', entitled: true, source: 'subscription' });
      vi.stubGlobal('fetch', answer({ error: 'daily_limit' }, 429));
      const user = userEvent.setup();
      renderEditor();
      await openBulk(user);

      setText(PROSE);
      await user.click(inBulk('Read with AI'));

      expect(await within(bulkDialog()).findByRole('alert')).toHaveTextContent("You've used today's AI reads. Try again tomorrow.");
      expect(box()).toHaveValue(PROSE);
      expect(loadRoleRules()).toBeNull();
    });

    it('opens the account page beside the timer for a free plan', async () => {
      setFlags({ pro: true, roles_ai: true });
      setEntitlement({ plan: 'free', entitled: false });
      const opened = vi.fn();
      vi.stubGlobal('open', opened);
      const user = userEvent.setup();
      renderEditor();
      await openBulk(user);

      await user.click(inBulk('Upload a photo or file (Pro)'));

      // A new tab: going to /account in this one would unmount the timer and the unsaved edit.
      expect(opened).toHaveBeenCalledWith('/account', '_blank', 'noopener');
      expect(trackEvent).toHaveBeenCalledWith('roles_ai_upgrade_opened', { surface: 'web' });
      expect(box()).toHaveValue(PREFILL);
    });
  });
});

/**
 * The club / Mine tabs in the banner move this device between the two lists
 * by writing the preset source only; neither list is copied or cleared. The
 * Zoom app's EditRulesModal.test.jsx has the same check for its editor.
 */
describe('the club / Mine tabs', () => {
  beforeEach(() => {
    setFlags({ pro: true });
  });

  it('switch the preset source between club and personal without touching either list', async () => {
    const user = userEvent.setup();
    const mine = { 'Standard Speech': { green: 10, yellow: 20, red: 30 } };
    localStorage.setItem('toastmaster_role_rules', JSON.stringify(mine));
    joinClub();
    renderEditor();

    // A device with its own presets opens on them.
    expect(screen.getByText(/^My presets$/)).toBeInTheDocument();
    expect(localStorage.getItem(PRESET_SOURCE_STORAGE_KEY)).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Downtown Speakers' }));
    expect(await screen.findByText(/Downtown Speakers presets/)).toBeInTheDocument();
    expect(localStorage.getItem(PRESET_SOURCE_STORAGE_KEY)).toBe('club');

    await user.click(screen.getByRole('button', { name: 'Mine' }));
    expect(await screen.findByText(/^My presets$/)).toBeInTheDocument();
    expect(localStorage.getItem(PRESET_SOURCE_STORAGE_KEY)).toBe('personal');

    // Neither list was written over by the switch.
    expect(loadRoleRules()).toEqual(mine);
    expect(loadClubPresets().rules).toEqual(CLUB_RULES);
  });
});
