import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { resetFlagsForTests, resetPromptState, recordSpeechFinished, setFlags } from '@toastmaster-timer/shared';
import { setUserProperties, trackEvent } from '../utils/posthog';
import { NEW_LOOK_CHOICE_KEY, setNewLookChoice } from '../hooks/useNewLook';
import OldLookBanner, { NEW_LOOK_TRY_CLOSED_KEY } from './OldLookBanner';

vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn(), setUserProperties: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  resetPromptState();
  resetFlagsForTests();
  setNewLookChoice(null);
  vi.clearAllMocks();
});

const tryBanner = () => screen.queryByTestId('new-look-try-banner');
const welcome = () => screen.queryByText('New here?');

describe("today's panel's banner", () => {
  it('shows nothing until the flags are known', () => {
    render(<OldLookBanner onStartTour={() => {}} />);
    expect(tryBanner()).toBeNull();
    expect(welcome()).toBeNull();
    act(() => setFlags({ new_look: true }));
    expect(tryBanner()).not.toBeNull();
  });

  it('offers no try while new_look is off: someone new gets "New here?" instead', () => {
    setFlags({ new_look: false });
    const onStartTour = vi.fn();
    render(<OldLookBanner onStartTour={onStartTour} />);
    expect(tryBanner()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try the new look' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Take the tour' }));
    expect(onStartTour).toHaveBeenCalledWith('welcome');
  });

  it("offers the new look and the tour to every device on today's panel while new_look is on", () => {
    recordSpeechFinished();
    setFlags({ new_look: true });
    const onStartTour = vi.fn();
    const { rerender } = render(<OldLookBanner onStartTour={onStartTour} />);
    expect(tryBanner()).toHaveTextContent("A more modern look is ready. Try it now: it becomes everyone's timer on January 30.");
    // One banner: the "New here?" note waits.
    expect(welcome()).toBeNull();
    rerender(<OldLookBanner onStartTour={onStartTour} />);
    expect(trackEvent).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith('new_look_try_shown', { surface: 'zoom' });

    fireEvent.click(screen.getByRole('button', { name: 'Take the tour' }));
    expect(onStartTour).toHaveBeenCalledWith('banner');
    // The tour leaves the offer up.
    expect(tryBanner()).not.toBeNull();
  });

  it('counts a try, marks the person, and chooses the new look on this device', () => {
    setFlags({ new_look: true });
    render(<OldLookBanner onStartTour={() => {}} tourTaken />);
    fireEvent.click(screen.getByRole('button', { name: 'Try the new look' }));
    expect(trackEvent).toHaveBeenCalledWith('new_look_tried', {
      surface: 'zoom',
      source: 'old_look_banner',
      took_tour: true,
    });
    expect(setUserProperties).toHaveBeenCalledWith({ new_look_tried: true });
    expect(localStorage.getItem(NEW_LOOK_CHOICE_KEY)).toBe('new');
  });

  it('stays closed after the × on this device, and brings no "New here?" in its place', () => {
    setFlags({ new_look: true });
    const { unmount } = render(<OldLookBanner onStartTour={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(tryBanner()).toBeNull();
    expect(welcome()).toBeNull();
    expect(localStorage.getItem(NEW_LOOK_TRY_CLOSED_KEY)).toBe('1');
    expect(trackEvent).toHaveBeenCalledWith('new_look_try_dismissed', { surface: 'zoom', took_tour: false });
    unmount();
    render(<OldLookBanner onStartTour={() => {}} />);
    expect(tryBanner()).toBeNull();
  });

  it('leaves a device that reverted to its own note', () => {
    setNewLookChoice('old');
    setFlags({ new_look: true });
    render(<OldLookBanner onStartTour={() => {}} />);
    expect(tryBanner()).toBeNull();
    expect(welcome()).toBeNull();
  });
});
