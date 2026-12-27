import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { resetFlagsForTests, setFlags } from '@toastmaster-timer/shared';
import { NEW_LOOK_CHOICE_KEY, setNewLookChoice } from '../hooks/useNewLook';
import { setUserProperties, trackEvent } from '../utils/posthog';
import OverlayModeMenu from './OverlayModeMenu';

vi.mock('../utils/zoomSdk', () => ({
  OVERLAY_MODE_CARD: 'card',
  OVERLAY_MODE_CAMERA: 'camera',
  OVERLAY_MODE_STAGE: 'stage',
  isVideoOverlayMode: (mode) => mode !== 'stage',
}));
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn(), setUserProperties: vi.fn() }));

beforeEach(() => {
  localStorage.clear();
  resetFlagsForTests();
  setNewLookChoice(null);
  vi.clearAllMocks();
});

const openMenu = () => fireEvent.click(screen.getByRole('button', { name: /^Display mode:/ }));

describe('the display menu', () => {
  it('ends with Take the tour, which closes the menu and starts it', () => {
    const onStartTour = vi.fn();
    render(<OverlayModeMenu value="camera" onChange={() => {}} onStartTour={onStartTour} />);
    openMenu();
    const items = screen.getAllByRole('menuitem');
    expect(items.at(-1)).toHaveTextContent('Take the tour');
    fireEvent.click(screen.getByRole('menuitem', { name: /Take the tour/ }));
    expect(onStartTour).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('has no tour item where nobody runs one', () => {
    render(<OverlayModeMenu value="stage" onChange={() => {}} />);
    openMenu();
    expect(screen.queryByRole('menuitem', { name: /Take the tour/ })).toBeNull();
  });
});

describe('the display menu: Use the new look', () => {
  const item = () => screen.queryByRole('menuitem', { name: /Use the new look/ });

  it('is only there while new_look is on', () => {
    render(<OverlayModeMenu value="camera" onChange={() => {}} />);
    openMenu();
    expect(item()).toBeNull();
    act(() => setFlags({ new_look: false }));
    expect(item()).toBeNull();
    act(() => setFlags({ new_look: true }));
    expect(item()).toHaveTextContent('For everyone from January 30');
  });

  it('is last, under Take the tour, in every mode', () => {
    setFlags({ new_look: true });
    const { rerender } = render(<OverlayModeMenu value="camera" onChange={() => {}} onStartTour={() => {}} />);
    openMenu();
    for (const mode of ['camera', 'card', 'stage']) {
      rerender(<OverlayModeMenu value={mode} onChange={() => {}} onStartTour={() => {}} />);
      const items = screen.getAllByRole('menuitem');
      expect(items.at(-2)).toHaveTextContent('Take the tour');
      expect(items.at(-1)).toHaveTextContent('Use the new look');
    }
  });

  it('counts as a try on a device that never tried it', () => {
    setFlags({ new_look: true });
    render(<OverlayModeMenu value="camera" onChange={() => {}} />);
    openMenu();
    fireEvent.click(item());
    expect(localStorage.getItem(NEW_LOOK_CHOICE_KEY)).toBe('new');
    expect(trackEvent.mock.calls).toEqual([['new_look_tried', { surface: 'zoom', source: 'display_menu' }]]);
    expect(setUserProperties.mock.calls).toEqual([[{ new_look_tried: true }]]);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('counts as a return on a device that went back to the old look', () => {
    setFlags({ new_look: true });
    setNewLookChoice('old');
    render(<OverlayModeMenu value="camera" onChange={() => {}} />);
    openMenu();
    fireEvent.click(item());
    expect(localStorage.getItem(NEW_LOOK_CHOICE_KEY)).toBe('new');
    expect(trackEvent.mock.calls).toEqual([['new_look_restored', { surface: 'zoom', source: 'display_menu' }]]);
    expect(setUserProperties.mock.calls).toEqual([[{ new_look_reverted: false }]]);
  });
});
