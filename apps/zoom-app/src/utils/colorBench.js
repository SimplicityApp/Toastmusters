/**
 * The colour benchmark (dev builds only, VITE_ENABLE_COLOR_BENCH=true).
 *
 * Plays a speech's worth of Zoom pushes on a fixed schedule: the readout once a
 * second, and a card colour change every few seconds, cycling green, yellow,
 * red, blue so every change is a new picture. Each change goes through
 * applyOverlay tagged as a threshold, exactly as TimerContext sends one, so the
 * SDK's own timings (card_color_applied) come back for it.
 *
 * The SDK can only say when Zoom replied, not when the video changed. For that,
 * the panel shows a reference swatch and readout that change in the same turn
 * as each push, and a screen capture of the swatch beside the video measures
 * the gap frame by frame (zoom-app-testing, references/bench.md).
 */

export const BENCH_COLORS = ['green', 'yellow', 'red', 'blue'];

export const BENCH_DEFAULTS = Object.freeze({
  changes: 24,
  spacingMs: 6000,
  warmupMs: 4000,
  // 'flag' follows the readout_lane flag; 'on' and 'off' override it.
  lane: 'flag',
  // The same for the color_frame flag. On, it needs the lane on or 'flag'.
  frame: 'flag',
});

// How long the run waits for the last changes to settle before it reports.
const SETTLE_TIMEOUT_MS = 30000;

const STEP_ORDER = { label: 0, warmup: 1, color: 1 };

/**
 * What a run pushes and when, relative to its start. The readout ticks every
 * second from 0 until one spacing after the last change; changes start after
 * the warm-up, on whole seconds when the spacing is, so a change lands on the
 * same tick as a readout, as a threshold does. At the same moment the readout
 * goes first, as in TimerContext's tick.
 *
 * @param {{changes?: number, spacingMs?: number, warmupMs?: number}} [options]
 * @returns {Array<{at: number, kind: 'label'|'warmup'|'color', seconds?: number, color?: string, index?: number}>}
 */
export function benchPlan(options = {}) {
  const { changes, spacingMs, warmupMs } = { ...BENCH_DEFAULTS, ...options };
  const steps = [{ at: 0, kind: 'warmup', color: 'blue' }];
  const endMs = warmupMs + changes * spacingMs;
  for (let at = 0; at <= endMs; at += 1000) steps.push({ at, kind: 'label', seconds: at / 1000 });
  for (let index = 0; index < changes; index += 1) {
    steps.push({ at: warmupMs + index * spacingMs, kind: 'color', color: BENCH_COLORS[index % BENCH_COLORS.length], index });
  }
  return steps.sort((a, b) => a.at - b.at || STEP_ORDER[a.kind] - STEP_ORDER[b.kind]);
}

/** m:ss, as the readout shows it. */
export function benchLabel(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Nearest-rank percentile of the finite numbers in values, or null when none.
 * @param {number[]} values
 * @param {number} p - 0..100
 */
export function percentile(values, p) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

// What the summary reports, per change: the app's own measure of the push and
// the parts of it the SDK reports.
const SUMMARY_METRICS = [
  ['settle_ms', (r) => (r.settledAt != null ? r.settledAt - r.sentAt : null)],
  ['total_ms', (r) => r.timing?.total_ms],
  ['color_frame_ms', (r) => r.timing?.color_frame_ms],
  ['queue_wait_ms', (r) => r.timing?.queue_wait_ms],
  ['bg_reply_ms', (r) => r.timing?.bg_reply_ms],
  ['fg_reply_ms', (r) => r.timing?.fg_reply_ms],
  ['filter_reply_ms', (r) => r.timing?.filter_reply_ms],
  ['readout_lag_ms_max', (r) => r.timing?.readout_lag_ms_max],
];

/**
 * p50, p90 and max of each metric over the changes that have it.
 * @param {Array<Object>} records
 * @returns {Object<string, {n: number, p50: number|null, p90: number|null, max: number|null}>}
 */
export function summarizeBench(records) {
  const summary = {};
  for (const [name, read] of SUMMARY_METRICS) {
    const values = records.map(read).filter((v) => Number.isFinite(v));
    if (values.length === 0) continue;
    summary[name] = {
      n: values.length,
      p50: percentile(values, 50),
      p90: percentile(values, 90),
      max: Math.max(...values),
    };
  }
  return summary;
}

/**
 * The run as plain text, for the clipboard and the run log.
 * @param {Object} result - startColorBench's result
 */
export function formatBenchReport(result) {
  const lines = [
    `colour bench ${new Date(result.startedAt).toISOString()} · ${result.records.length} changes every ${result.options.spacingMs / 1000} s · lane ${result.lane} · frame ${result.frame} · mode ${result.overlayMode ?? '?'}${result.stopped ? ' · stopped early' : ''}`,
    'metric               n    p50    p90    max',
  ];
  for (const [name, s] of Object.entries(result.summary)) {
    lines.push(`${name.padEnd(20)} ${String(s.n).padStart(2)} ${String(s.p50).padStart(6)} ${String(s.p90).padStart(6)} ${String(s.max).padStart(6)}`);
  }
  lines.push('#  colour  sent_at        settle  total  frame  bg     fg     lag_max  pipeline');
  for (const r of result.records) {
    const t = r.timing ?? {};
    const cell = (v, w) => String(v ?? '-').padStart(w);
    lines.push(
      `${cell(r.index, 2)} ${r.color.padEnd(7)} ${r.sentAt} ${cell(r.settledAt != null ? r.settledAt - r.sentAt : null, 6)} ${cell(t.total_ms, 6)} ${cell(t.color_frame_ms, 6)} ${cell(t.bg_reply_ms, 6)} ${cell(t.fg_reply_ms, 6)} ${cell(t.readout_lag_ms_max, 8)}  ${t.pipeline ?? '-'}`,
    );
  }
  return lines.join('\n');
}

/**
 * Start a run. Nothing here reads the clock or the SDK directly, so tests drive
 * it with fakes.
 *
 * @param {Object} options - BENCH_DEFAULTS' keys
 * @param {Object} deps
 * @param {Function} deps.applyOverlay - (url, meta?) => Promise
 * @param {Function} deps.setOverlayTimeLabel - (label|null) => void
 * @param {Function} deps.getBackgroundUrl - (color) => url
 * @param {Function} deps.addTimingListener - (fn) => unsubscribe
 * @param {Function} [deps.setReadoutLaneOverride] - (boolean|null) => void
 * @param {Function} [deps.setColorFrameOverride] - (boolean|null) => void
 * @param {Function} [deps.getOverlayMode] - () => mode
 * @param {Function} [deps.onStep] - Called in the same turn as each push:
 *   {kind: 'label', label} | {kind: 'color', color, index, warmup}
 * @param {Function} [deps.now] - epoch ms
 * @param {Function} [deps.setTimer] - (fn, ms) => id
 * @param {Function} [deps.clearTimer] - (id) => void
 * @returns {{done: Promise<Object>, stop: () => void}}
 */
export function startColorBench(options, deps) {
  const opts = { ...BENCH_DEFAULTS, ...options };
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id));
  const onStep = deps.onStep ?? (() => {});

  const plan = benchPlan(opts);
  const records = [];
  const pending = [];
  let next = 0;
  let timer = null;
  let finished = false;
  let stopped = false;
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });

  if (opts.lane === 'on' || opts.lane === 'off') deps.setReadoutLaneOverride?.(opts.lane === 'on');
  if (opts.frame === 'on' || opts.frame === 'off') deps.setColorFrameOverride?.(opts.frame === 'on');

  // Each threshold's card_color_applied carries its colour; give it to the
  // oldest change of that colour still without one.
  const unlisten = deps.addTimingListener((name, properties) => {
    if (name !== 'card_color_applied') return;
    const record = records.find((r) => !r.timing && r.color === properties?.status);
    if (record) record.timing = properties;
  });

  const startedAt = now();

  const runStep = (step) => {
    if (step.kind === 'label') {
      const label = benchLabel(step.seconds);
      deps.setOverlayTimeLabel(label);
      onStep({ kind: 'label', label });
      return;
    }
    const url = deps.getBackgroundUrl(step.color);
    if (step.kind === 'warmup') {
      // Untagged: the first push also reads the organizer's own background,
      // which a real speech pays for at blue, not at a threshold.
      onStep({ kind: 'color', color: step.color, warmup: true });
      Promise.resolve(deps.applyOverlay(url)).catch(() => {});
      return;
    }
    const sentAt = now();
    const record = { index: step.index, color: step.color, plannedAt: startedAt + step.at, sentAt, settledAt: null, timing: null };
    records.push(record);
    onStep({ kind: 'color', color: step.color, index: step.index, warmup: false });
    const settled = Promise.resolve(deps.applyOverlay(url, {
      trigger: 'threshold',
      status: step.color,
      detectLagMs: sentAt - record.plannedAt,
      detectedAt: sentAt,
    })).then(
      () => { record.settledAt = now(); },
      (error) => { record.settledAt = now(); record.error = String(error?.message ?? error); },
    );
    pending.push(settled);
  };

  const finish = async () => {
    if (finished) return;
    finished = true;
    if (timer != null) clearTimer(timer);
    deps.setOverlayTimeLabel(null);
    onStep({ kind: 'label', label: null });
    await Promise.race([
      Promise.all(pending),
      new Promise((resolve) => { setTimer(resolve, SETTLE_TIMEOUT_MS); }),
    ]);
    // The timing event leaves on a zero-delay timer after the push settles.
    await new Promise((resolve) => { setTimer(resolve, 50); });
    unlisten();
    if (opts.lane === 'on' || opts.lane === 'off') deps.setReadoutLaneOverride?.(null);
    if (opts.frame === 'on' || opts.frame === 'off') deps.setColorFrameOverride?.(null);
    const result = {
      startedAt,
      options: { changes: opts.changes, spacingMs: opts.spacingMs, warmupMs: opts.warmupMs },
      lane: opts.lane,
      frame: opts.frame,
      overlayMode: deps.getOverlayMode?.() ?? null,
      stopped,
      records,
      summary: summarizeBench(records),
    };
    resolveDone(result);
  };

  const pump = () => {
    timer = null;
    if (finished) return;
    const elapsed = now() - startedAt;
    while (next < plan.length && plan[next].at <= elapsed) {
      runStep(plan[next]);
      next += 1;
    }
    if (next >= plan.length) {
      finish();
      return;
    }
    // Re-read the clock each time rather than chaining fixed delays, so a late
    // timer doesn't push every later step back.
    timer = setTimer(pump, Math.max(0, plan[next].at - (now() - startedAt)));
  };

  pump();

  return {
    done,
    stop: () => {
      stopped = true;
      finish();
    },
  };
}
