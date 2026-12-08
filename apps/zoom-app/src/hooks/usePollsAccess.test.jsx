import { renderHook } from '@testing-library/react';
import { resetEntitlementForTests, resetFlagsForTests, setEntitlement, setFlags } from '@toastmaster-timer/shared';
import { POLLS_LOCK_MESSAGES, usePollsAccess } from './usePollsAccess';

const PRO = { plan: 'pro', status: 'active', entitled: true, source: 'subscription' };
const FREE = { plan: 'free', status: null, entitled: false, source: 'none' };

beforeEach(() => {
  resetFlagsForTests();
  resetEntitlementForTests();
});

const access = () => renderHook(() => usePollsAccess()).result.current;

describe('usePollsAccess', () => {
  it('is usable only with the polls flag and Pro, as the Worker checks', () => {
    setFlags({ pro: true, polls: true });
    setEntitlement(PRO);
    expect(access()).toEqual({ usable: true, lockReason: null });
  });

  it("locks for a free plan once polls and Pro are out, and says it is Pro's", () => {
    setFlags({ pro: true, polls: true });
    setEntitlement(FREE);
    expect(access()).toEqual({ usable: false, lockReason: 'pro' });
    expect(POLLS_LOCK_MESSAGES.pro).toMatch(/Pro feature\. Voting is free/);
  });

  it('says coming soon while polls or Pro are not out, whatever the plan', () => {
    setFlags({ pro: true, polls: false });
    setEntitlement(PRO);
    expect(access()).toEqual({ usable: false, lockReason: 'unreleased' });
    setFlags({ pro: false, polls: true });
    setEntitlement(FREE);
    expect(access()).toEqual({ usable: false, lockReason: 'unreleased' });
    expect(POLLS_LOCK_MESSAGES.unreleased).toBe('Hold tight! Polls are coming soon.');
  });

  it('shows no lock until the flags and the plan are known', () => {
    expect(access()).toEqual({ usable: false, lockReason: null });
  });
});
