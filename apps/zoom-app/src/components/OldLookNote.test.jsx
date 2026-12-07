import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { resetFlagsForTests, setFlags } from '@toastmaster-timer/shared';
import { setUserProperties, trackEvent } from '../utils/posthog';
import { NEW_LOOK_OPT_OUT_KEY, setNewLookOptOut } from '../hooks/useNewLook';
import OldLookNote, { OLD_LOOK_NOTE_CLOSED_KEY } from './OldLookNote';

vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn(), setUserProperties: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  resetFlagsForTests();
  setNewLookOptOut(false);
  vi.clearAllMocks();
});

const note = () => screen.queryByTestId('announcement-banner');

describe('the old-look note', () => {
  it('shows nothing to anyone who did not revert, or while flags load', () => {
    render(<OldLookNote />);
    expect(note()).toBeNull();
    act(() => setNewLookOptOut(true));
    expect(note()).toBeNull();
    act(() => setFlags({ new_look: false }));
    expect(note()).toBeNull();
  });

  it('offers the new look again to a device that reverted from it', () => {
    setNewLookOptOut(true);
    setFlags({ new_look: true });
    render(<OldLookNote />);
    expect(note()).toHaveTextContent('Old look: you switched back on this device. Use the new look');

    fireEvent.click(screen.getByRole('button', { name: 'Use the new look' }));
    expect(trackEvent).toHaveBeenCalledWith('new_look_restored', { surface: 'zoom', source: 'old_look_note' });
    expect(setUserProperties).toHaveBeenCalledWith({ new_look_reverted: false });
    expect(localStorage.getItem(NEW_LOOK_OPT_OUT_KEY)).toBeNull();
    expect(note()).toBeNull();
  });

  it('stays closed after the × on this device', () => {
    setNewLookOptOut(true);
    setFlags({ new_look: true });
    const { unmount } = render(<OldLookNote />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(note()).toBeNull();
    expect(localStorage.getItem(OLD_LOOK_NOTE_CLOSED_KEY)).toBe('1');
    expect(trackEvent).toHaveBeenCalledWith('old_look_note_dismissed', { surface: 'zoom' });
    // Closing the note keeps the old look.
    expect(localStorage.getItem(NEW_LOOK_OPT_OUT_KEY)).toBe('1');
    unmount();
    render(<OldLookNote />);
    expect(note()).toBeNull();
  });
});
