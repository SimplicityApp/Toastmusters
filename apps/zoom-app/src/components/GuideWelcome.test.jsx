import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { recordSpeechFinished, resetPromptState } from '@toastmaster-timer/shared';
import { trackEvent } from '../utils/posthog';
import { setNewLookChoice } from '../hooks/useNewLook';
import GuideWelcome, { GUIDE_WELCOME_CLOSED_KEY } from './GuideWelcome';

vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  resetPromptState();
  setNewLookChoice(null);
  vi.clearAllMocks();
});

const note = () => screen.queryByTestId('announcement-banner');

describe('the "New here?" note', () => {
  it('offers the tour to a device that has never finished a speech, and counts it once', () => {
    const onStartTour = vi.fn();
    const { rerender } = render(<GuideWelcome onStartTour={onStartTour} />);
    expect(note()).toHaveTextContent('New here? A one-minute tour shows you around. Take the tour');
    rerender(<GuideWelcome onStartTour={onStartTour} />);
    expect(trackEvent).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith('guide_welcome_shown', { surface: 'zoom' });

    fireEvent.click(screen.getByRole('button', { name: 'Take the tour' }));
    expect(onStartTour).toHaveBeenCalledTimes(1);
    // Taken once: the menu has it from now on.
    expect(note()).toBeNull();
    expect(localStorage.getItem(GUIDE_WELCOME_CLOSED_KEY)).toBe('1');
  });

  it('stays closed after the × on this device', () => {
    const { unmount } = render(<GuideWelcome onStartTour={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(note()).toBeNull();
    expect(trackEvent).toHaveBeenCalledWith('guide_welcome_dismissed', { surface: 'zoom' });
    unmount();
    render(<GuideWelcome onStartTour={() => {}} />);
    expect(note()).toBeNull();
  });

  it('is not for anyone who has timed a speech here', () => {
    recordSpeechFinished();
    render(<GuideWelcome onStartTour={() => {}} />);
    expect(note()).toBeNull();
    expect(trackEvent).not.toHaveBeenCalled();
  });

  it('goes once the first speech is finished', () => {
    render(<GuideWelcome onStartTour={() => {}} />);
    expect(note()).not.toBeNull();
    act(() => {
      recordSpeechFinished();
    });
    expect(note()).toBeNull();
  });

  it('is not for a device that reverted from the new look', () => {
    setNewLookChoice('old');
    render(<GuideWelcome onStartTour={() => {}} />);
    expect(note()).toBeNull();
  });
});
