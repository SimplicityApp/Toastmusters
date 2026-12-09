import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { resetEntitlementForTests, resetFlagsForTests, setEntitlement, setFlags } from '@toastmaster-timer/shared';
import NavTabs from './NavTabs';

vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));

const PRO = { plan: 'pro', status: 'active', entitled: true, source: 'subscription' };

beforeEach(() => {
  resetFlagsForTests();
  resetEntitlementForTests();
});

function renderTabs(activeTab = 'live') {
  const onTabChange = vi.fn();
  render(<NavTabs activeTab={activeTab} onTabChange={onTabChange} />);
  return onTabChange;
}

const pollTab = () => screen.getByRole('button', { name: 'POLL' });

// Today's panel: the POLL tab is locked the way the Sounds button is (owner,
// 2026-12-09): greyed, a small lock, the reason on hover, and it still opens.
describe('the POLL tab lock', () => {
  it("greys a free plan's POLL tab, with a lock and why, and still opens it", () => {
    setFlags({ pro: true, polls: true });
    setEntitlement({ plan: 'free' });
    const onTabChange = renderTabs();
    expect(pollTab()).toHaveAttribute('data-locked', 'true');
    expect(pollTab()).toHaveAttribute('data-tooltip', expect.stringMatching(/^Running a poll is a Pro feature/));
    expect(pollTab().className).toMatch(/text-gray-300/);
    expect(screen.getByTestId('poll-tab-lock')).toBeInTheDocument();
    fireEvent.click(pollTab());
    expect(onTabChange).toHaveBeenCalledWith('poll');
  });

  it('keeps the lock on the open tab, without the grey', () => {
    setFlags({ pro: true, polls: true });
    setEntitlement({ plan: 'free' });
    renderTabs('poll');
    expect(screen.getByTestId('poll-tab-lock')).toBeInTheDocument();
    expect(pollTab().className).toMatch(/text-blue-600/);
  });

  it('shows no lock to Pro, and none on the other tabs', () => {
    setFlags({ pro: true, polls: true });
    setEntitlement(PRO);
    renderTabs();
    expect(pollTab()).not.toHaveAttribute('data-locked');
    expect(screen.queryByTestId('poll-tab-lock')).toBeNull();
    for (const name of ['AGENDA', 'LIVE', 'REPORT']) {
      expect(screen.getByRole('button', { name })).not.toHaveAttribute('data-locked');
    }
  });

  it('says coming soon while polls are not out, as Sounds does', () => {
    setFlags({ pro: true, polls: false });
    setEntitlement(PRO);
    renderTabs();
    expect(pollTab()).toHaveAttribute('data-tooltip', 'Hold tight! Polls are coming soon.');
  });

  it('shows no lock until the flags and the plan are known', () => {
    renderTabs();
    expect(screen.queryByTestId('poll-tab-lock')).toBeNull();
  });
});
