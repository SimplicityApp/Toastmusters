import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import {
  loadRoleRules,
  resetClubForTests,
  resetEntitlementForTests,
  resetFlagsForTests,
  setEntitlement,
  setFlags,
} from '@toastmaster-timer/shared';
import { ToastProvider } from '../context/ToastContext';
import { TimerProvider } from '../context/TimerContext';
import { trackEvent } from '../utils/posthog';
import RulesSheet from './RulesSheet';

/**
 * Bulk edit roles in design B's rules sheet (#241): a sheet of its own that
 * takes the rules sheet's place, so the two never stack, and hands back to it
 * with the draft (and the bulk edit) still there.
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
vi.mock('../components/UpgradeModal', () => ({
  default: ({ onClose, source }) => (
    <div role="dialog" aria-label="Upgrade to Pro" data-source={source}>
      <button type="button" onClick={onClose}>
        Close upgrade
      </button>
    </div>
  ),
}));

const renderSheet = () => {
  const onClose = vi.fn();
  render(
    <ToastProvider>
      <TimerProvider>
        <RulesSheet open onClose={onClose} />
      </TimerProvider>
    </ToastProvider>
  );
  return { onClose };
};

const rulesSheet = () => screen.queryByRole('dialog', { name: 'Roles & timing rules' });
const bulkSheet = () => screen.queryByRole('dialog', { name: 'Bulk edit roles' });
const box = () => within(bulkSheet()).getByRole('textbox', { name: 'Roles as text' });
const setText = (text) => fireEvent.change(box(), { target: { value: text } });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetFlagsForTests();
  resetEntitlementForTests();
  resetClubForTests();
  global.fetch = vi.fn();
});

describe('Bulk edit roles in the rules sheet', () => {
  it('sits beside Add role', () => {
    renderSheet();
    const button = within(rulesSheet()).getByRole('button', { name: 'Bulk edit roles' });
    expect(button.parentElement).toBe(within(rulesSheet()).getByRole('button', { name: 'Add role' }).parentElement);
  });

  it('opens in place of the rules sheet, and Apply brings the rules back with the change', async () => {
    const { onClose } = renderSheet();

    fireEvent.click(screen.getByRole('button', { name: 'Bulk edit roles' }));
    expect(rulesSheet()).toBeNull();
    expect(bulkSheet()).toBeInTheDocument();
    expect(box().value).toMatch(/^Short Roles: 0:30 \/ 0:45 \/ 1:00\n/);
    expect(trackEvent).toHaveBeenCalledWith('roles_bulk_edit_opened', { surface: 'zoom', look: 'b', roles: 8 });

    setText(box().value.replace('Ice Breaker: 4:00 / 5:00 / 6:00', 'Ice Breaker: 4:30 / 5:00 / 6:00') + 'Ah Counter: 1-2 min\n');
    fireEvent.click(within(bulkSheet()).getByRole('button', { name: 'Review changes' }));
    expect(screen.getByTestId('roles-bulk-summary')).toHaveTextContent('1 added · 1 changed · 7 unchanged');
    fireEvent.click(within(bulkSheet()).getByRole('button', { name: 'Apply 2 changes' }));

    expect(bulkSheet()).toBeNull();
    const sheet = rulesSheet();
    expect(within(sheet).getByRole('button', { name: /Ice Breaker\s*4:30 · 5:00 · 6:00/ })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: /Ah Counter\s*1:00 · 1:30 · 2:00/ })).toBeInTheDocument();
    // Named already, so a bulk-added role does not open for its name the way Add role's does.
    expect(within(sheet).queryByRole('textbox', { name: 'Role name' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(loadRoleRules()).toBeNull();

    await act(async () => {
      fireEvent.click(within(sheet).getByRole('button', { name: 'Save' }));
    });
    expect(onClose).toHaveBeenCalled();
    const stored = loadRoleRules();
    expect(stored['Ice Breaker']).toMatchObject({ green: 270, yellow: 300, red: 360 });
    expect(stored['Ah Counter']).toEqual({ green: 60, yellow: 90, red: 120, graceAfterRed: 30 });
  });

  it('keeps the draft while it is open: Cancel and Escape go back to the rules as they were', () => {
    const { onClose } = renderSheet();

    fireEvent.click(screen.getByRole('button', { name: 'Add role' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Role name' }), { target: { value: 'Timer Report' } });

    fireEvent.click(screen.getByRole('button', { name: 'Bulk edit roles' }));
    // The box opens on the list on screen, the row not yet saved included.
    expect(box().value).toContain('Timer Report: 0:30 / 0:45 / 1:00 + 0:15\n');
    fireEvent.click(within(bulkSheet()).getByRole('button', { name: 'Cancel' }));

    expect(bulkSheet()).toBeNull();
    expect(within(rulesSheet()).getByRole('textbox', { name: 'Role name' })).toHaveValue('Timer Report');

    fireEvent.click(screen.getByRole('button', { name: 'Bulk edit roles' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(bulkSheet()).toBeNull();
    expect(rulesSheet()).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(within(rulesSheet()).getByRole('textbox', { name: 'Role name' })).toHaveValue('Timer Report');
  });

  it('shows the upgrade in place of both sheets on a free plan, then comes back to the text', async () => {
    setFlags({ pro: true, roles_ai: true });
    setEntitlement({ plan: 'free' });
    renderSheet();

    fireEvent.click(screen.getByRole('button', { name: 'Bulk edit roles' }));
    setText('Our Ah Counter speaks for 1 to 2 minutes.');
    fireEvent.click(within(bulkSheet()).getByRole('button', { name: 'Upload a photo or file (Pro)' }));

    // Loaded lazily, as on the Agenda tab.
    expect(await screen.findByRole('dialog', { name: 'Upgrade to Pro' })).toHaveAttribute('data-source', 'roles_ai');
    expect(bulkSheet()).toBeNull();
    expect(rulesSheet()).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Close upgrade' }));
    expect(box()).toHaveValue('Our Ah Counter speaks for 1 to 2 minutes.');
    expect(rulesSheet()).toBeNull();
  });
});
