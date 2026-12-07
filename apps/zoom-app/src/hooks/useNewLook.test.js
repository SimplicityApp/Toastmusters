import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { resetFlagsForTests, setFlags } from '@toastmaster-timer/shared';
import { useNewLook, NEW_LOOK_LAST_KEY, NEW_LOOK_OPT_OUT_KEY, setNewLookOptOut } from './useNewLook';

describe('useNewLook', () => {
  beforeEach(() => {
    resetFlagsForTests();
    localStorage.clear();
  });

  it('starts on today\'s panel on a device that has never had an answer', () => {
    const { result } = renderHook(() => useNewLook());
    expect(result.current).toBe(false);
  });

  it('follows the server once flags land, and remembers the answer', () => {
    const { result } = renderHook(() => useNewLook());
    act(() => {
      setFlags({ new_look: true });
    });
    expect(result.current).toBe(true);
    expect(localStorage.getItem(NEW_LOOK_LAST_KEY)).toBe('1');

    act(() => {
      setFlags({ new_look: false });
    });
    expect(result.current).toBe(false);
    expect(localStorage.getItem(NEW_LOOK_LAST_KEY)).toBe('0');
  });

  it('answers the remembered value while flags are unknown, so the new look does not flash the old one', () => {
    localStorage.setItem(NEW_LOOK_LAST_KEY, '1');
    const { result } = renderHook(() => useNewLook());
    expect(result.current).toBe(true);
  });

  it('keeps today\'s panel on a device that chose "Revert to old look", flag or not', () => {
    localStorage.setItem(NEW_LOOK_LAST_KEY, '1');
    localStorage.setItem(NEW_LOOK_OPT_OUT_KEY, '1');
    const { result } = renderHook(() => useNewLook());
    expect(result.current).toBe(false);
    act(() => {
      setFlags({ new_look: true });
    });
    expect(result.current).toBe(false);
    // The server's answer is still remembered, for when the device goes back.
    expect(localStorage.getItem(NEW_LOOK_LAST_KEY)).toBe('1');
  });

  it('switches at once when the device reverts, and back when it restores', () => {
    const { result } = renderHook(() => useNewLook());
    act(() => {
      setFlags({ new_look: true });
    });
    expect(result.current).toBe(true);

    act(() => setNewLookOptOut(true));
    expect(result.current).toBe(false);
    expect(localStorage.getItem(NEW_LOOK_OPT_OUT_KEY)).toBe('1');

    act(() => setNewLookOptOut(false));
    expect(result.current).toBe(true);
    expect(localStorage.getItem(NEW_LOOK_OPT_OUT_KEY)).toBeNull();
  });

  it('still reverts for this session when storage refuses the write', () => {
    const { result } = renderHook(() => useNewLook());
    act(() => {
      setFlags({ new_look: true });
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    try {
      act(() => setNewLookOptOut(true));
      expect(result.current).toBe(false);
    } finally {
      setItem.mockRestore();
      act(() => setNewLookOptOut(false));
    }
    expect(result.current).toBe(true);
  });

  it('lets the server overrule a remembered answer', () => {
    localStorage.setItem(NEW_LOOK_LAST_KEY, '1');
    const { result } = renderHook(() => useNewLook());
    act(() => {
      setFlags({});
    });
    expect(result.current).toBe(false);
  });
});
