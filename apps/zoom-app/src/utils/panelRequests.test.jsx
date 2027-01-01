import '@testing-library/jest-dom';
import { act, render } from '@testing-library/react';
import { useState } from 'react';
import {
  peekPanelRequest,
  requestPanel,
  resetPanelRequestsForTests,
  takePanelRequest,
  usePanelRequest,
} from './panelRequests';

beforeEach(() => {
  resetPanelRequestsForTests();
});

function Taker({ parts, onRequest }) {
  usePanelRequest(parts, onRequest);
  return null;
}

function Switcher({ onRequest }) {
  usePanelRequest(['sounds'], onRequest, { take: false });
  return null;
}

describe('panel requests', () => {
  it('waits for a part that handles it, and is taken once', () => {
    requestPanel('sounds');
    expect(takePanelRequest(['agenda'])).toBeNull();
    expect(peekPanelRequest()).toBe('sounds');
    expect(takePanelRequest(['sounds', 'cards'])).toBe('sounds');
    expect(takePanelRequest(['sounds'])).toBeNull();
  });

  it('reaches a part on screen at once, and one that mounts later', () => {
    const onScreen = vi.fn();
    render(<Taker parts={['agenda', 'poll']} onRequest={onScreen} />);
    act(() => requestPanel('poll'));
    expect(onScreen).toHaveBeenCalledWith('poll');
    expect(peekPanelRequest()).toBeNull();

    act(() => requestPanel('cards'));
    expect(onScreen).toHaveBeenCalledTimes(1);
    const later = vi.fn();
    render(<Taker parts={['sounds', 'cards']} onRequest={later} />);
    expect(later).toHaveBeenCalledWith('cards');
    expect(peekPanelRequest()).toBeNull();
  });

  it('lets a shell switch tabs on the way without taking the request', () => {
    const switchTab = vi.fn();
    render(<Switcher onRequest={switchTab} />);
    act(() => requestPanel('sounds'));
    expect(switchTab).toHaveBeenCalledWith('sounds');
    expect(peekPanelRequest()).toBe('sounds');

    function Tab() {
      const [open, setOpen] = useState(null);
      usePanelRequest(['sounds'], setOpen);
      return open ? <p>{open} sheet</p> : null;
    }
    const { getByText } = render(<Tab />);
    expect(getByText('sounds sheet')).toBeInTheDocument();
    expect(peekPanelRequest()).toBeNull();
  });

  it('reaches the shell first, even when the tab that takes it mounted before (#373)', () => {
    const order = [];
    render(<Taker parts={['sounds', 'cards']} onRequest={(part) => order.push(`tab ${part}`)} />);
    render(<Switcher onRequest={(part) => order.push(`shell ${part}`)} />);
    act(() => requestPanel('sounds'));
    expect(order).toEqual(['shell sounds', 'tab sounds']);
    expect(peekPanelRequest()).toBeNull();
  });
});
