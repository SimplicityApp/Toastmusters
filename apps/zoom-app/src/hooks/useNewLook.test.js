import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { resetFlagsForTests, setFlags } from '@toastmaster-timer/shared';
import { useNewLook, isNewLookDrawn, NEW_LOOK_LAST_KEY, NEW_LOOK_CHOICE_KEY, setNewLookChoice } from './useNewLook';

describe('useNewLook', () => {
  beforeEach(() => {
    resetFlagsForTests();
    localStorage.clear();
    setNewLookChoice(null);
  });

  it("starts on today's panel on a device that has never had an answer", () => {
    const { result } = renderHook(() => useNewLook());
    expect(result.current).toBe(false);
  });

  it("keeps today's panel as the default while new_look is on: design B is opt-in", () => {
    const { result } = renderHook(() => useNewLook());
    act(() => {
      setFlags({ new_look: true });
    });
    expect(result.current).toBe(false);
    expect(localStorage.getItem(NEW_LOOK_LAST_KEY)).toBe('0');
  });

  it('draws design B on a device that tried it, only while new_look is on, and remembers it', () => {
    const { result } = renderHook(() => useNewLook());
    act(() => {
      setFlags({ new_look: true });
    });
    act(() => setNewLookChoice('new'));
    expect(result.current).toBe(true);
    expect(localStorage.getItem(NEW_LOOK_CHOICE_KEY)).toBe('new');
    // Remembered, so the next open does not flash today's panel first.
    expect(localStorage.getItem(NEW_LOOK_LAST_KEY)).toBe('1');

    // The flag going off sends it back, choice or not.
    act(() => {
      setFlags({ new_look: false });
    });
    expect(result.current).toBe(false);
    expect(localStorage.getItem(NEW_LOOK_LAST_KEY)).toBe('0');
    expect(localStorage.getItem(NEW_LOOK_CHOICE_KEY)).toBe('new');
  });

  it('answers the remembered value while flags are unknown, so the new look does not flash the old one', () => {
    localStorage.setItem(NEW_LOOK_LAST_KEY, '1');
    localStorage.setItem(NEW_LOOK_CHOICE_KEY, 'new');
    const { result } = renderHook(() => useNewLook());
    expect(result.current).toBe(true);
  });

  it('never draws design B from a remembered answer alone, without the choice', () => {
    localStorage.setItem(NEW_LOOK_LAST_KEY, '1');
    const { result } = renderHook(() => useNewLook());
    expect(result.current).toBe(false);
  });

  it("switches at once when the device goes back, and keeps today's panel after that", () => {
    const { result } = renderHook(() => useNewLook());
    act(() => {
      setFlags({ new_look: true });
    });
    act(() => setNewLookChoice('new'));
    expect(result.current).toBe(true);

    act(() => setNewLookChoice('old'));
    expect(result.current).toBe(false);
    expect(localStorage.getItem(NEW_LOOK_CHOICE_KEY)).toBe('old');

    act(() => setNewLookChoice('new'));
    expect(result.current).toBe(true);
  });

  it('still goes back for this session when storage refuses the write', () => {
    const { result } = renderHook(() => useNewLook());
    act(() => {
      setFlags({ new_look: true });
    });
    act(() => setNewLookChoice('new'));
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    try {
      act(() => setNewLookChoice('old'));
      expect(result.current).toBe(false);
    } finally {
      setItem.mockRestore();
      act(() => setNewLookChoice('new'));
    }
    expect(result.current).toBe(true);
  });

  it('lets the server overrule a remembered answer', () => {
    localStorage.setItem(NEW_LOOK_LAST_KEY, '1');
    localStorage.setItem(NEW_LOOK_CHOICE_KEY, 'new');
    const { result } = renderHook(() => useNewLook());
    act(() => {
      setFlags({});
    });
    expect(result.current).toBe(false);
  });

  it('ignores a choice it does not know', () => {
    localStorage.setItem(NEW_LOOK_CHOICE_KEY, 'sideways');
    const { result } = renderHook(() => useNewLook());
    act(() => {
      setFlags({ new_look: true });
    });
    expect(result.current).toBe(false);
  });

  it('answers outside React what it draws: isNewLookDrawn, for counting a speech on design B', () => {
    // No choice: today's panel, whatever the flag or a remembered answer.
    localStorage.setItem(NEW_LOOK_LAST_KEY, '1');
    expect(isNewLookDrawn()).toBe(false);
    setNewLookChoice('new');
    // Flags not in yet: the remembered answer, as useNewLook draws it.
    expect(isNewLookDrawn()).toBe(true);
    localStorage.setItem(NEW_LOOK_LAST_KEY, '0');
    expect(isNewLookDrawn()).toBe(false);
    // Flags in: the flag decides.
    setFlags({ new_look: true });
    expect(isNewLookDrawn()).toBe(true);
    setFlags({ new_look: false });
    expect(isNewLookDrawn()).toBe(false);
    setNewLookChoice('old');
    setFlags({ new_look: true });
    expect(isNewLookDrawn()).toBe(false);
  });
});
