import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { setUserProperties, trackEvent } from '../utils/posthog';
import { NEW_LOOK_OPT_OUT_KEY, setNewLookOptOut } from '../hooks/useNewLook';
import NewLookBanner, { NEW_LOOK_BANNER_CLOSED_KEY } from './NewLookBanner';

vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn(), setUserProperties: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  setNewLookOptOut(false);
  vi.clearAllMocks();
});

const banner = () => screen.queryByTestId('new-look-banner');

describe('the new-look banner', () => {
  it('says the new look is in, with Learn more and Revert to old look', () => {
    render(<NewLookBanner onLearnMore={() => {}} />);
    expect(banner()).toHaveTextContent(
      'The new look is in. The timer sits in the middle now, with your settings under Look & sound.'
    );
    expect(screen.getByRole('button', { name: 'Learn more' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revert to old look' })).toBeInTheDocument();
    expect(trackEvent).toHaveBeenCalledWith('new_look_banner_shown', { surface: 'zoom' });
  });

  it('counts a Learn more and starts the tour', () => {
    const onLearnMore = vi.fn();
    render(<NewLookBanner onLearnMore={onLearnMore} />);
    fireEvent.click(screen.getByRole('button', { name: 'Learn more' }));
    expect(onLearnMore).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith('new_look_learn_more_clicked', { surface: 'zoom' });
  });

  it('counts a revert, marks the person, and keeps the old look on this device', () => {
    render(<NewLookBanner onLearnMore={() => {}} tourTaken />);
    fireEvent.click(screen.getByRole('button', { name: 'Revert to old look' }));
    expect(trackEvent).toHaveBeenCalledWith('new_look_reverted', { surface: 'zoom', source: 'banner', took_tour: true });
    expect(setUserProperties).toHaveBeenCalledWith({ new_look_reverted: true });
    expect(localStorage.getItem(NEW_LOOK_OPT_OUT_KEY)).toBe('1');
  });

  it('stays closed after the × on this device, and is not counted as shown again', () => {
    const { unmount } = render(<NewLookBanner onLearnMore={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(banner()).toBeNull();
    expect(localStorage.getItem(NEW_LOOK_BANNER_CLOSED_KEY)).toBe('1');
    expect(trackEvent).toHaveBeenCalledWith('new_look_banner_dismissed', { surface: 'zoom', took_tour: false });
    unmount();

    vi.clearAllMocks();
    render(<NewLookBanner onLearnMore={() => {}} />);
    expect(banner()).toBeNull();
    expect(trackEvent).not.toHaveBeenCalledWith('new_look_banner_shown', expect.anything());
  });
});
