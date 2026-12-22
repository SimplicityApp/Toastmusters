import { describe, it, expect, vi } from 'vitest';
import { benchPlan, benchLabel, percentile, summarizeBench, formatBenchReport, startColorBench } from './colorBench';

/** A clock and timers the test moves by hand. */
function fakeClock(start = 1_700_000_000_000) {
  let t = start;
  let nextId = 0;
  const timers = [];
  const flush = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  };
  return {
    now: () => t,
    setTimer: (fn, ms) => {
      nextId += 1;
      timers.push({ id: nextId, at: t + ms, fn });
      return nextId;
    },
    clearTimer: (id) => {
      const k = timers.findIndex((x) => x.id === id);
      if (k >= 0) timers.splice(k, 1);
    },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at || a.id - b.id);
        const due = timers[0];
        if (!due || due.at > end) break;
        timers.shift();
        t = due.at;
        due.fn();
        await flush();
      }
      t = end;
      await flush();
    },
  };
}

/**
 * The SDK as the bench sees it: each card push settles after `replyMs`, then
 * its card_color_applied goes to the listeners on a zero-delay timer, as
 * sendTimingEvent does.
 */
function fakeSdk(clock, { replyMs = 2000 } = {}) {
  const listeners = new Set();
  const calls = [];
  const sdk = {
    calls,
    applyOverlay: vi.fn((url, meta) => {
      calls.push({ kind: 'card', url, meta, at: clock.now() });
      return new Promise((resolve) => {
        clock.setTimer(() => {
          resolve();
          if (meta?.trigger === 'threshold') {
            clock.setTimer(() => {
              for (const fn of listeners) fn('card_color_applied', { status: meta.status, total_ms: replyMs + 10, bg_reply_ms: replyMs, fg_reply_ms: 40, readout_lag_ms_max: 900, pipeline: 'background_fileurl' });
            }, 0);
          }
        }, replyMs);
      });
    }),
    setOverlayTimeLabel: vi.fn((label) => calls.push({ kind: 'label', label, at: clock.now() })),
    getBackgroundUrl: (color) => `https://zoom.example/backgrounds/${color}.png`,
    addTimingListener: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    setReadoutLaneOverride: vi.fn(),
    getOverlayMode: () => 'camera',
    listenerCount: () => listeners.size,
  };
  return sdk;
}

describe('benchPlan', () => {
  it('ticks the readout every second and changes colour every spacing after the warm-up, cycling green, yellow, red, blue', () => {
    const plan = benchPlan({ changes: 5, spacingMs: 3000, warmupMs: 2000 });
    expect(plan[0]).toEqual({ at: 0, kind: 'label', seconds: 0 });
    expect(plan[1]).toEqual({ at: 0, kind: 'warmup', color: 'blue' });
    const colors = plan.filter((s) => s.kind === 'color');
    expect(colors.map((s) => [s.at, s.color])).toEqual([
      [2000, 'green'], [5000, 'yellow'], [8000, 'red'], [11000, 'blue'], [14000, 'green'],
    ]);
    const labels = plan.filter((s) => s.kind === 'label');
    expect(labels.map((s) => s.at)).toEqual(Array.from({ length: 18 }, (_, i) => i * 1000));
  });

  it('puts the readout before the card when both fall on the same second, as the timer tick does', () => {
    const plan = benchPlan({ changes: 1, spacingMs: 1000, warmupMs: 3000 });
    const at3 = plan.filter((s) => s.at === 3000).map((s) => s.kind);
    expect(at3).toEqual(['label', 'color']);
  });
});

describe('benchLabel and percentile', () => {
  it('formats m:ss', () => {
    expect(benchLabel(0)).toBe('0:00');
    expect(benchLabel(65.9)).toBe('1:05');
  });

  it('takes the nearest rank and skips what is not a number', () => {
    expect(percentile([5, 1, 3, null, 4, 2], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90)).toBe(9);
    expect(percentile([], 50)).toBeNull();
  });
});

describe('startColorBench', () => {
  it('pushes each readout and colour on schedule, and records what the SDK reported for each change', async () => {
    const clock = fakeClock();
    const sdk = fakeSdk(clock, { replyMs: 2000 });
    const steps = [];
    const run = startColorBench(
      { changes: 3, spacingMs: 4000, warmupMs: 2000 },
      { ...sdk, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, onStep: (s) => steps.push({ ...s, calls: sdk.calls.length }) },
    );

    await clock.advance(2000 + 3 * 4000 + 40000);
    const result = await run.done;

    const cards = sdk.calls.filter((c) => c.kind === 'card');
    expect(cards.map((c) => [c.at - result.startedAt, c.url.split('/').pop(), c.meta?.trigger ?? null])).toEqual([
      [0, 'blue.png', null],
      [2000, 'green.png', 'threshold'],
      [6000, 'yellow.png', 'threshold'],
      [10000, 'red.png', 'threshold'],
    ]);
    expect(cards[1].meta).toMatchObject({ status: 'green', detectLagMs: 0 });
    const labels = sdk.calls.filter((c) => c.kind === 'label');
    expect(labels.slice(0, 3).map((c) => [c.at - result.startedAt, c.label])).toEqual([[0, '0:00'], [1000, '0:01'], [2000, '0:02']]);
    // Taken off when the run ends.
    expect(labels.at(-1).label).toBeNull();

    // The swatch flips in the same turn as the push it stands for: the very
    // next thing sent is that card.
    const greenStep = steps.find((s) => s.kind === 'color' && s.color === 'green');
    expect(greenStep).toMatchObject({ index: 0, warmup: false });
    expect(sdk.calls[greenStep.calls]).toMatchObject({ kind: 'card', url: expect.stringContaining('green') });

    expect(result.records.map((r) => [r.color, r.settledAt - r.sentAt, r.timing?.bg_reply_ms])).toEqual([
      ['green', 2000, 2000], ['yellow', 2000, 2000], ['red', 2000, 2000],
    ]);
    expect(result.summary.settle_ms).toEqual({ n: 3, p50: 2000, p90: 2000, max: 2000 });
    expect(result.summary.readout_lag_ms_max).toMatchObject({ n: 3, p50: 900 });
    expect(result.overlayMode).toBe('camera');
    expect(sdk.listenerCount()).toBe(0);
  });

  it('gives each card_color_applied to the oldest change of its colour, even when they settle out of order', async () => {
    const clock = fakeClock();
    const sdk = fakeSdk(clock, { replyMs: 5000 });
    const run = startColorBench(
      { changes: 5, spacingMs: 1000, warmupMs: 1000 },
      { ...sdk, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
    );
    await clock.advance(60000);
    const result = await run.done;
    // green, yellow, red, blue, green: the two greens each got one report.
    expect(result.records.map((r) => [r.color, r.timing?.status])).toEqual([
      ['green', 'green'], ['yellow', 'yellow'], ['red', 'red'], ['blue', 'blue'], ['green', 'green'],
    ]);
  });

  it('overrides the readout lane for the run and hands it back to the flag afterwards', async () => {
    const clock = fakeClock();
    const sdk = fakeSdk(clock);
    const run = startColorBench(
      { changes: 1, spacingMs: 1000, warmupMs: 1000, lane: 'off' },
      { ...sdk, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
    );
    expect(sdk.setReadoutLaneOverride.mock.calls).toEqual([[false]]);
    await clock.advance(60000);
    const result = await run.done;
    expect(sdk.setReadoutLaneOverride.mock.calls).toEqual([[false], [null]]);
    expect(result.lane).toBe('off');
  });

  it('leaves the flag alone when the run follows it', async () => {
    const clock = fakeClock();
    const sdk = fakeSdk(clock);
    const run = startColorBench({ changes: 1, spacingMs: 1000, warmupMs: 1000 }, { ...sdk, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
    await clock.advance(60000);
    await run.done;
    expect(sdk.setReadoutLaneOverride).not.toHaveBeenCalled();
  });

  it('stops early on stop(), says so, and pushes nothing more', async () => {
    const clock = fakeClock();
    const sdk = fakeSdk(clock, { replyMs: 500 });
    const run = startColorBench({ changes: 10, spacingMs: 2000, warmupMs: 1000 }, { ...sdk, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
    await clock.advance(3500);
    run.stop();
    const pushed = sdk.calls.length;
    await clock.advance(60000);
    const result = await run.done;
    expect(result.stopped).toBe(true);
    expect(result.records.map((r) => r.color)).toEqual(['green', 'yellow']);
    // stop() cleared the readout at once, and nothing went out after it.
    expect(sdk.calls.slice(pushed)).toEqual([]);
    expect(sdk.calls.at(-1)).toMatchObject({ kind: 'label', label: null });
  });

  it('does not wait forever for a push Zoom never answers', async () => {
    const clock = fakeClock();
    const sdk = fakeSdk(clock);
    sdk.applyOverlay.mockImplementation(() => new Promise(() => {}));
    const run = startColorBench({ changes: 1, spacingMs: 1000, warmupMs: 1000 }, { ...sdk, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
    await clock.advance(2000 + 30000 + 100);
    const result = await run.done;
    expect(result.records[0].settledAt).toBeNull();
    expect(result.summary.settle_ms).toBeUndefined();
  });
});

describe('summarizeBench and formatBenchReport', () => {
  it('reports p50, p90 and max per metric and lists every change', () => {
    const records = [1000, 2000, 3000, 4000].map((ms, i) => ({
      index: i, color: 'green', sentAt: 1_000 + i, settledAt: 1_000 + i + ms, timing: { total_ms: ms, bg_reply_ms: ms - 50, pipeline: 'background_fileurl' },
    }));
    const summary = summarizeBench(records);
    expect(summary.total_ms).toEqual({ n: 4, p50: 2000, p90: 4000, max: 4000 });
    expect(summary.fg_reply_ms).toBeUndefined();
    const text = formatBenchReport({ startedAt: 0, options: { spacingMs: 6000 }, lane: 'on', frame: 'off', overlayMode: 'camera', stopped: false, records, summary });
    expect(text).toContain('4 changes every 6 s · lane on · frame off · mode camera');
    expect(text).toMatch(/total_ms\s+4\s+2000\s+4000\s+4000/);
    expect(text.split('\n').filter((l) => l.includes('background_fileurl'))).toHaveLength(4);
  });
});
