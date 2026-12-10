import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import {
  TUTORIALS_URL,
  loadPromptState,
  resetClubForTests,
  resetEntitlementForTests,
  resetFlagsForTests,
  setEntitlement,
  setFlags,
} from '@toastmaster-timer/shared';
import { ToastProvider } from '../context/ToastContext';
import { openExternalUrl } from '../utils/zoomSdk';
import { setUserProperties, trackEvent } from '../utils/posthog';
import { NEW_LOOK_CHOICE_KEY, setNewLookChoice } from '../hooks/useNewLook';
import TopBar from './TopBar';

vi.mock('../utils/zoomSdk', () => ({ openExternalUrl: vi.fn(async () => true) }));
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn(), setUserProperties: vi.fn() }));

const PRO = { plan: 'pro', status: 'active', entitled: true, source: 'subscription' };

function renderBar(props = {}) {
  const handlers = { onTabChange: vi.fn(), onClearVideo: vi.fn(), onOpenRules: vi.fn(), onStartTour: vi.fn() };
  render(
    <ToastProvider>
      <TopBar activeTab="live" {...handlers} {...props} />
    </ToastProvider>
  );
  return handlers;
}

const openMore = () => fireEvent.click(screen.getByRole('button', { name: 'More' }));
const menuItems = () => screen.getAllByRole('menuitem').map((item) => item.textContent.trim());

beforeEach(() => {
  localStorage.clear();
  resetFlagsForTests();
  resetEntitlementForTests();
  resetClubForTests();
  setNewLookChoice(null);
  vi.clearAllMocks();
});

describe('the section switch', () => {
  it('names the timer "Timer" and keeps its PostHog id', async () => {
    vi.useFakeTimers();
    try {
      const { onTabChange } = renderBar();
      expect(screen.getByRole('button', { name: 'Timer' })).toHaveAttribute('aria-current', 'page');
      fireEvent.click(screen.getByRole('button', { name: 'Agenda' }));
      expect(onTabChange).toHaveBeenCalledWith('agenda');
      act(() => vi.runAllTimers());
      expect(trackEvent).toHaveBeenCalledWith('tab_viewed', { tab_name: 'agenda', previous_tab: 'live', look: 'b' });
    } finally {
      vi.useRealTimers();
    }
  });
});

// #160: the Pro chip left the top row for the footer's middle column, in both looks.
describe('no Pro chip in the top row', () => {
  it('has none while pro is off', () => {
    setFlags({ pro: false });
    renderBar();
    expect(screen.queryByRole('button', { name: /pro/i })).toBeNull();
  });

  it('has none for a free plan once pro is on', () => {
    setFlags({ pro: true });
    setEntitlement({ plan: 'free' });
    renderBar();
    expect(screen.queryByRole('button', { name: /upgrade to pro/i })).toBeNull();
    expect(screen.queryByTestId('pro-new-dot')).toBeNull();
  });

  it('has none for a Pro plan', () => {
    setFlags({ pro: true });
    setEntitlement(PRO);
    renderBar();
    expect(screen.queryByRole('button', { name: /manage your pro plan/i })).toBeNull();
  });
});

describe('the ⋯ menu', () => {
  // #160: Send feedback and Rate the app moved into the footer's Feedback menu.
  it('holds the timer tools, the tour and the how-to videos while pro is off', () => {
    setFlags({ pro: false });
    renderBar();
    openMore();
    expect(menuItems()).toEqual([
      'Roles & timing rules',
      'Clear the timer from my video',
      'Take the tour',
      'How-to videos',
    ]);
  });

  it('adds your plan and the club code once pro is on', () => {
    setFlags({ pro: true });
    setEntitlement({ plan: 'free' });
    renderBar();
    openMore();
    expect(screen.getByText('Your plan')).toBeInTheDocument();
    expect(menuItems()).toEqual(
      expect.arrayContaining([
        'See Pro',
        'Join my club with a code',
        'Roles & timing rules',
        'Clear the timer from my video',
        'How-to videos',
      ])
    );
    expect(menuItems()).not.toContain('Send feedback');
    expect(menuItems()).not.toContain('Rate the app');
  });

  it('hands Clear and the rules to the shell, and closes', () => {
    const { onClearVideo, onOpenRules } = renderBar();
    openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Clear the timer from my video' }));
    expect(onClearVideo).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
    openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Roles & timing rules' }));
    expect(onOpenRules).toHaveBeenCalledTimes(1);
  });

  it('hands Take the tour to the shell, any time, and closes', () => {
    const { onStartTour } = renderBar();
    openMore();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Take the tour' }));
    expect(onStartTour).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
    // Focus goes back to ⋯, where the tour hands it back when it ends.
    expect(screen.getByRole('button', { name: 'More' })).toHaveFocus();
  });

  it('gives a device that chose the new look itself the way back, and counts it', () => {
    setNewLookChoice('new');
    renderBar();
    openMore();
    expect(menuItems().at(-1)).toBe('Back to the old look');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Back to the old look' }));
    expect(trackEvent).toHaveBeenCalledWith('new_look_reverted', { surface: 'zoom', source: 'more_menu', revert_count: 1 });
    expect(setUserProperties).toHaveBeenCalledWith({ new_look_reverted: true });
    expect(localStorage.getItem(NEW_LOOK_CHOICE_KEY)).toBe('old');
    expect(loadPromptState().newLook.reverts).toBe(1);
  });

  it('opens the tutorials in the browser', async () => {
    renderBar();
    openMore();
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'How-to videos' }));
    });
    expect(openExternalUrl).toHaveBeenCalledWith(TUTORIALS_URL);
  });

  it('has no Send feedback or Rate the app: they live in the footer now', () => {
    renderBar();
    openMore();
    expect(screen.queryByRole('menuitem', { name: 'Send feedback' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Rate the app' })).toBeNull();
  });

  it('moves between items with the arrow keys and closes on Escape', () => {
    renderBar();
    openMore();
    const first = screen.getAllByRole('menuitem')[0];
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(screen.getAllByRole('menuitem')[1]).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

// The Poll tab is locked the way Sounds is (owner, 2026-12-09): greyed, a small
// lock, the reason on hover, and it still opens.
describe('the Poll tab lock', () => {
  const pollTab = () => screen.getByRole('button', { name: 'Poll' });

  it('greys a free plan\'s Poll tab, with a lock and why, and still opens it', () => {
    setFlags({ pro: true, polls: true });
    setEntitlement({ plan: 'free' });
    const { onTabChange } = renderBar();
    expect(pollTab()).toHaveAttribute('data-locked', 'true');
    expect(pollTab()).toHaveAttribute('data-tooltip', expect.stringMatching(/^Running a poll is a Pro feature/));
    expect(screen.getByTestId('poll-tab-lock')).toBeInTheDocument();
    expect(pollTab().className).toMatch(/text-slate-400/);
    fireEvent.click(pollTab());
    expect(onTabChange).toHaveBeenCalledWith('poll');
  });

  it('shows no lock to Pro', () => {
    setFlags({ pro: true, polls: true });
    setEntitlement(PRO);
    renderBar();
    expect(pollTab()).not.toHaveAttribute('data-locked');
    expect(screen.queryByTestId('poll-tab-lock')).toBeNull();
  });

  it('says coming soon while polls are not out, as Sounds does', () => {
    setFlags({ pro: true, polls: false });
    setEntitlement(PRO);
    renderBar();
    expect(pollTab()).toHaveAttribute('data-tooltip', 'Hold tight! Polls are coming soon.');
  });

  it('shows no lock until the flags and the plan are known', () => {
    renderBar();
    expect(screen.queryByTestId('poll-tab-lock')).toBeNull();
  });
});
