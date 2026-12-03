import '@testing-library/jest-dom';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../context/ToastContext';
import { TimerProvider } from '../context/TimerContext';
import {
  getStageWinners,
  resetClubForTests,
  resetEntitlementForTests,
  resetFlagsForTests,
  setEntitlement,
  setFlags,
  setStageWinners,
} from '@toastmaster-timer/shared';
import PollTab from './PollTab';

/**
 * Found in the real Zoom client (meeting-polls MP-08, run 2026-11-28): "Show
 * on Stage" points the owner at the LIVE tab, and leaving the POLL tab drops
 * its closed view, Hide from Stage included. Whatever the tab shows next, the
 * winners still on the Stage can be taken down from it.
 */

vi.mock('../utils/zoomSdk', () => {
  const named = {
    getBackgroundUrl: vi.fn((color) => `/backgrounds/${color}.png`),
    isOverlayActive: vi.fn(() => false),
    getOverlayMode: vi.fn(() => 'card'),
    isVideoOverlayMode: vi.fn(() => false),
    OVERLAY_MODE_CARD: 'card',
    isApiAvailable: vi.fn(() => true),
    readAppContext: vi.fn(async () => 'ctx-owner'),
    readZoomUserSummary: vi.fn(async () => ({ status: 'authorized', role: 'host' })),
  };
  return new Proxy(named, {
    get: (target, prop) => {
      if (prop in target || typeof prop !== 'string' || prop === 'then' || prop === '__esModule') return target[prop];
      target[prop] = vi.fn();
      return target[prop];
    },
    has: (target, prop) => prop in target || typeof prop === 'string',
  });
});
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));
vi.mock('../utils/zoomIdentity', () => ({
  getSessionToken: vi.fn(() => 'session-token'),
  resolveZoomIdentity: vi.fn(async () => ({ identified: true, uid: 'owner-uid' })),
  resetZoomIdentityForTests: vi.fn(),
}));

const PRO = { plan: 'pro', status: 'active', entitled: true, source: 'subscription' };

function renderTab() {
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <TimerProvider>
        <PollTab />
      </TimerProvider>
    </ToastProvider>
  );
  return user;
}

beforeEach(() => {
  localStorage.clear();
  resetClubForTests();
  resetEntitlementForTests();
  resetFlagsForTests();
  setFlags({ pro: true, polls: true, polls_zoom: false });
  setEntitlement(PRO);
  globalThis.fetch = vi.fn(async () => new Response('{}', { status: 404 }));
  setStageWinners(null);
});

describe('winners left on the Stage', () => {
  it('can be hidden from the setup view, and the offer goes with them', async () => {
    setStageWinners([{ role: 'Standard Speech', label: 'Best Speaker', winners: ['Bob'] }]);
    const user = renderTab();

    await user.click(await screen.findByRole('button', { name: /hide from stage/i }));

    expect(getStageWinners()).toBeNull();
    await waitFor(() => expect(screen.queryByRole('button', { name: /hide from stage/i })).not.toBeInTheDocument());
  });

  it('offers nothing when no winners are up', async () => {
    renderTab();
    await screen.findByRole('button', { name: /open poll/i });
    expect(screen.queryByRole('button', { name: /hide from stage/i })).not.toBeInTheDocument();
  });
});
