import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { resetFlagsForTests, setFlags } from '@toastmaster-timer/shared';
import { setUserProperties, trackEvent } from '../utils/posthog';
import { NEW_LOOK_CHOICE_KEY, setNewLookChoice } from '../hooks/useNewLook';
import OldLookNote, { OLD_LOOK_NOTE_CLOSED_KEY } from './OldLookNote';

vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn(), setUserProperties: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  resetFlagsForTests();
  setNewLookChoice(null);
  vi.clearAllMocks();
});

const note = () => screen.queryByTestId('announcement-banner');

describe('the old-look note', () => {
  it('shows nothing to anyone who did not revert, or while flags load', () => {
    render(<OldLookNote />);
    expect(note()).toBeNull();
    act(() => setNewLookChoice('old'));
    expect(note()).toBeNull();
    act(() => setFlags({ new_look: false }));
    expect(note()).toBeNull();
  });

  it('offers the new look again to a device that reverted from it', () => {
    setNewLookChoice('old');
    setFlags({ new_look: true });
    render(<OldLookNote />);
    expect(note()).toHaveTextContent('Old look: you switched back on this device. Use the new look');

    fireEvent.click(screen.getByRole('button', { name: 'Use the new look' }));
    expect(trackEvent).toHaveBeenCalledWith('new_look_restored', { surface: 'zoom', source: 'old_look_note' });
    expect(setUserProperties).toHaveBeenCalledWith({ new_look_reverted: false });
    expect(localStorage.getItem(NEW_LOOK_CHOICE_KEY)).toBe('new');
    expect(note()).toBeNull();
  });

  it('stays closed after the × on this device', () => {
    setNewLookChoice('old');
    setFlags({ new_look: true });
    const { unmount } = render(<OldLookNote />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(note()).toBeNull();
    expect(localStorage.getItem(OLD_LOOK_NOTE_CLOSED_KEY)).toBe('1');
    expect(trackEvent).toHaveBeenCalledWith('old_look_note_dismissed', { surface: 'zoom' });
    // Closing the note keeps the old look.
    expect(localStorage.getItem(NEW_LOOK_CHOICE_KEY)).toBe('old');
    unmount();
    render(<OldLookNote />);
    expect(note()).toBeNull();
  });

  it('offers the way back to a device that reverted from a try, while new_look_try is on', () => {
    setNewLookChoice('old');
    setFlags({ new_look: false, new_look_try: true });
    render(<OldLookNote />);
    fireEvent.click(screen.getByRole('button', { name: 'Use the new look' }));
    // 'new', so the try keeps design B with new_look off.
    expect(localStorage.getItem(NEW_LOOK_CHOICE_KEY)).toBe('new');
  });

  it('says nothing once neither flag opens the new look', () => {
    setNewLookChoice('old');
    setFlags({ new_look: false, new_look_try: false });
    render(<OldLookNote />);
    expect(note()).toBeNull();
  });
});
