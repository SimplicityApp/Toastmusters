import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import OverlayModeMenu from './OverlayModeMenu';

vi.mock('../utils/zoomSdk', () => ({
  OVERLAY_MODE_CARD: 'card',
  OVERLAY_MODE_CAMERA: 'camera',
  OVERLAY_MODE_STAGE: 'stage',
  isVideoOverlayMode: (mode) => mode !== 'stage',
}));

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
