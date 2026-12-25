import { startHeartbeat } from './heartbeat';

// jsdom has no Worker, so each test brings its own. That the real one loads and
// beats is checked in a browser: e2e/zoom.timer-flow.spec.js.
class FakeWorker {
  static last = null;
  constructor(url) {
    this.url = String(url);
    this.postMessage = vi.fn();
    this.terminate = vi.fn();
    FakeWorker.last = this;
  }
}

describe('startHeartbeat', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('beats on the page timer', () => {
    const onBeat = vi.fn();
    const stop = startHeartbeat(onBeat);

    vi.advanceTimersByTime(1000);

    expect(onBeat).toHaveBeenCalledTimes(4);
    stop();
  });

  it('beats on the worker while the page timer is held back', () => {
    const onBeat = vi.fn();
    const stop = startHeartbeat(onBeat);
    const worker = FakeWorker.last;
    expect(worker.url).toContain('heartbeatWorker.js');
    expect(worker.postMessage).toHaveBeenCalledWith(250);

    worker.onmessage({ data: null });
    worker.onmessage({ data: null });

    expect(onBeat).toHaveBeenCalledTimes(2);
    stop();
  });

  it('goes on without a worker where none can be made', () => {
    vi.stubGlobal('Worker', class { constructor() { throw new Error('refused'); } });
    const onBeat = vi.fn();
    const stop = startHeartbeat(onBeat);

    vi.advanceTimersByTime(500);

    expect(onBeat).toHaveBeenCalledTimes(2);
    stop();
  });

  it('stops both', () => {
    const onBeat = vi.fn();
    startHeartbeat(onBeat)();

    vi.advanceTimersByTime(1000);

    expect(onBeat).not.toHaveBeenCalled();
    expect(FakeWorker.last.terminate).toHaveBeenCalledOnce();
  });
});
