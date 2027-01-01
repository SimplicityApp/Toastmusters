import '@testing-library/jest-dom';
import { act, render } from '@testing-library/react';
import { useLayoutEffect, useState } from 'react';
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

function SoundsTab() {
  const [open, setOpen] = useState(null);
  usePanelRequest(['sounds'], setOpen);
  return open ? <p>{open} sheet</p> : null;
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

    const { getByText } = render(<SoundsTab />);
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

  it('is not lost to the tab just left, when it comes as the next one is drawn (#373)', () => {
    // A layout effect runs in that gap: the last tab is gone, its plain effects are not cleaned up yet.
    function NextTab() {
      useLayoutEffect(() => requestPanel('sounds'), []);
      return <p>next tab</p>;
    }
    function Shell() {
      const [tab, setTab] = useState('timer');
      usePanelRequest(['sounds'], () => setTab('timer'), { take: false });
      return (
        <>
          <button onClick={() => setTab('next')}>Next</button>
          {tab === 'timer' ? <SoundsTab /> : <NextTab />}
        </>
      );
    }
    const { getByText, queryByText } = render(<Shell />);
    act(() => getByText('Next').click());
    expect(queryByText('next tab')).toBeNull();
    expect(getByText('sounds sheet')).toBeInTheDocument();
    expect(peekPanelRequest()).toBeNull();
  });
});
