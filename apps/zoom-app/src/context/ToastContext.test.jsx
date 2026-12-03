import { renderHook, act } from '@testing-library/react';
import { ToastProvider, useToast } from './ToastContext';

function wrapper({ children }) {
  return <ToastProvider>{children}</ToastProvider>;
}

// A toast's auto-remove timer once outlived its test page: it fired after the
// page was torn down and failed a CI run in which every test had passed.
describe('ToastContext when the provider goes away', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('leaves no auto-remove timer behind', () => {
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() => useToast(), { wrapper });

    act(() => {
      result.current.showToast('Still on screen', 'info', 3000);
      result.current.showToast('And this one', 'warning', 6000);
    });
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts no timer for a toast asked for afterwards', () => {
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() => useToast(), { wrapper });
    const { showToast } = result.current;

    unmount();
    const id = showToast('Too late', 'info', 3000);

    expect(typeof id).toBe('string');
    expect(vi.getTimerCount()).toBe(0);
  });
});
