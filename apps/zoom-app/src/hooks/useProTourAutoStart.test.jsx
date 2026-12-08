import '@testing-library/jest-dom';
import { act, render } from '@testing-library/react';
import { resetEntitlementForTests, resetFlagsForTests, setEntitlement, setFlags } from '@toastmaster-timer/shared';
import { PRO_TOUR_DELAY_MS, PRO_TOUR_STARTED_KEY, markProTourStarted, useProTourAutoStart } from './useProTourAutoStart';
import { isFreshDevice } from '../utils/firstOpen';

let running = false;
vi.mock('../context/TimerContext', () => ({ useTimerTick: () => ({ isRunning: running }) }));
vi.mock('../utils/firstOpen', () => ({ isFreshDevice: vi.fn(() => false) }));

const PRO = { plan: 'pro', status: 'active', entitled: true, source: 'subscription' };

function Probe({ onStart, busy = false }) {
  useProTourAutoStart(onStart, busy);
  return null;
}

const later = (ms = PRO_TOUR_DELAY_MS + 100) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  document.body.innerHTML = '';
  running = false;
  isFreshDevice.mockReturnValue(false);
  resetEntitlementForTests();
  resetFlagsForTests();
  setFlags({ pro: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the Pro tour starting by itself', () => {
  it('starts once on a device with Pro, a moment after the plan is known', () => {
    setEntitlement(PRO);
    const onStart = vi.fn();
    const { unmount } = render(<Probe onStart={onStart} />);
    later(PRO_TOUR_DELAY_MS - 100);
    expect(onStart).not.toHaveBeenCalled();
    later(200);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(PRO_TOUR_STARTED_KEY)).toBeTruthy();
    unmount();

    // Never again on this device.
    const again = vi.fn();
    render(<Probe onStart={again} />);
    later(10_000);
    expect(again).not.toHaveBeenCalled();
  });

  it('starts when the device gets Pro while the panel is open', () => {
    setEntitlement({ plan: 'free' });
    const onStart = vi.fn();
    render(<Probe onStart={onStart} />);
    later(10_000);
    expect(onStart).not.toHaveBeenCalled();
    act(() => setEntitlement(PRO));
    later();
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it("waits out a running speech, another tour, and a sheet or dialog on screen", () => {
    setEntitlement(PRO);
    running = true;
    const onStart = vi.fn();
    const { rerender } = render(<Probe onStart={onStart} busy />);
    later(10_000);
    expect(onStart).not.toHaveBeenCalled();
    running = false;
    rerender(<Probe onStart={onStart} busy />);
    later(5_000);
    expect(onStart).not.toHaveBeenCalled();

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    rerender(<Probe onStart={onStart} busy={false} />);
    later(5_000);
    expect(onStart).not.toHaveBeenCalled();
    dialog.remove();
    later(2_000);
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it("never starts on a device's first open, for a free plan, or while Pro is not released", () => {
    const onStart = vi.fn();
    isFreshDevice.mockReturnValue(true);
    setEntitlement(PRO);
    const first = render(<Probe onStart={onStart} />);
    later(10_000);
    first.unmount();

    isFreshDevice.mockReturnValue(false);
    setEntitlement({ plan: 'free' });
    const free = render(<Probe onStart={onStart} />);
    later(10_000);
    free.unmount();

    setFlags({ pro: false });
    setEntitlement(PRO);
    render(<Probe onStart={onStart} />);
    later(10_000);
    expect(onStart).not.toHaveBeenCalled();
    expect(localStorage.getItem(PRO_TOUR_STARTED_KEY)).toBeNull();
  });

  it("waits out today's panel's own dialogs and an open menu, which carry no dialog role", () => {
    setEntitlement(PRO);
    const onStart = vi.fn();
    render(<Probe onStart={onStart} />);
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 bg-black bg-opacity-50';
    document.body.appendChild(overlay);
    later(6_000);
    expect(onStart).not.toHaveBeenCalled();
    overlay.remove();
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    document.body.appendChild(menu);
    later(3_000);
    expect(onStart).not.toHaveBeenCalled();
    menu.remove();
    later(2_000);
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('never starts by itself after the tour was taken from the Pro sheet', () => {
    setEntitlement(PRO);
    const onStart = vi.fn();
    // Held back (another tour running), then the person takes it from the sheet.
    const { rerender } = render(<Probe onStart={onStart} busy />);
    later(3_000);
    act(() => markProTourStarted());
    rerender(<Probe onStart={onStart} busy={false} />);
    later(10_000);
    expect(onStart).not.toHaveBeenCalled();
  });
});
