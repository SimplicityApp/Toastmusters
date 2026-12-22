import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ColorBenchPanel from './ColorBenchPanel';
import { applyOverlay, getOverlayMode, setColorFrameOverride } from '../utils/zoomSdk';
import { trackEvent } from '../utils/posthog';

vi.mock('../utils/zoomSdk', () => ({
  applyOverlay: vi.fn(() => Promise.resolve()),
  setOverlayTimeLabel: vi.fn(),
  getBackgroundUrl: (color) => `https://zoom.example/backgrounds/${color}.png`,
  addOverlayTimingListener: vi.fn(() => () => {}),
  setReadoutLaneOverride: vi.fn(),
  setColorFrameOverride: vi.fn(),
  getOverlayMode: vi.fn(() => 'camera'),
  isVideoOverlayMode: (mode) => mode !== 'stage',
  removeOverlay: vi.fn(),
}));
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));

describe('the colour benchmark panel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    delete window.__colorBench;
  });

  it('flips the swatch with each push, then shows the results and sends them', async () => {
    render(<ColorBenchPanel />);
    fireEvent.change(screen.getByLabelText('Changes'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Every (s)'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Colour frame'), { target: { value: 'on' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(setColorFrameOverride).toHaveBeenLastCalledWith(true);

    const swatch = screen.getByTestId('color-bench-swatch');
    expect(swatch).toHaveStyle({ backgroundColor: '#2563eb' }); // the blue warm-up
    expect(screen.getByTestId('color-bench-label')).toHaveTextContent('0:00');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(swatch).toHaveStyle({ backgroundColor: '#16a34a' });
    expect(applyOverlay).toHaveBeenLastCalledWith('https://zoom.example/backgrounds/green.png', expect.objectContaining({ trigger: 'threshold', status: 'green' }));
    expect(screen.getByTestId('color-bench-label')).toHaveTextContent('0:04');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByTestId('color-bench-result')).toHaveTextContent('2 changes every 1 s');
    expect(trackEvent).toHaveBeenCalledWith('color_bench_run', expect.objectContaining({ changes: 2, lane: 'flag', frame: 'on', records: expect.any(Array) }));
    expect(setColorFrameOverride).toHaveBeenLastCalledWith(null);
    expect(window.__colorBench.records.map((r) => r.color)).toEqual(['green', 'yellow']);
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument();
  });

  it('will not start outside the video modes', () => {
    getOverlayMode.mockReturnValue('stage');
    render(<ColorBenchPanel />);
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    expect(screen.getByText(/Switch to Timer \+ Camera or Timer Only first/)).toBeInTheDocument();
  });
});
