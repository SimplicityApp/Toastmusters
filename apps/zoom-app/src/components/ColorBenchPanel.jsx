import { useEffect, useRef, useState } from 'react';
import { copyText } from '@toastmaster-timer/shared';
import {
  applyOverlay,
  setOverlayTimeLabel,
  getBackgroundUrl,
  addOverlayTimingListener,
  setReadoutLaneOverride,
  setColorFrameOverride,
  getOverlayMode,
  isVideoOverlayMode,
  removeOverlay,
} from '../utils/zoomSdk';
import { BENCH_DEFAULTS, formatBenchReport, startColorBench } from '../utils/colorBench';
import { trackEvent } from '../utils/posthog';

// Plain, far-apart colours: the capture only needs to see the swatch change.
export const SWATCH_COLORS = {
  idle: '#111827',
  blue: '#2563eb',
  green: '#16a34a',
  yellow: '#eab308',
  red: '#dc2626',
};

/**
 * The colour benchmark's panel (dev builds with VITE_ENABLE_COLOR_BENCH=true).
 * See utils/colorBench.js for what a run does, and zoom-app-testing's
 * references/bench.md for capturing one.
 *
 * The swatch and readout are written straight to the DOM in the same turn as
 * each push, not through React state, so they paint on the next frame: they
 * are the "should have changed now" reference the capture measures against.
 */
export default function ColorBenchPanel() {
  const [changes, setChanges] = useState(BENCH_DEFAULTS.changes);
  const [spacingS, setSpacingS] = useState(BENCH_DEFAULTS.spacingMs / 1000);
  const [lane, setLane] = useState(BENCH_DEFAULTS.lane);
  const [frame, setFrame] = useState(BENCH_DEFAULTS.frame);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);
  const [copied, setCopied] = useState(false);
  const runRef = useRef(null);
  const swatchRef = useRef(null);
  const labelRef = useRef(null);

  useEffect(() => () => runRef.current?.stop(), []);

  const mode = getOverlayMode();
  const videoMode = isVideoOverlayMode(mode);

  const start = () => {
    setResult(null);
    setCopied(false);
    setRunning(true);
    const run = startColorBench(
      { changes: Number(changes) || BENCH_DEFAULTS.changes, spacingMs: (Number(spacingS) || BENCH_DEFAULTS.spacingMs / 1000) * 1000, lane, frame },
      {
        applyOverlay,
        setOverlayTimeLabel,
        getBackgroundUrl,
        addTimingListener: addOverlayTimingListener,
        setReadoutLaneOverride,
        setColorFrameOverride,
        getOverlayMode,
        onStep: (step) => {
          if (step.kind === 'color' && swatchRef.current) {
            swatchRef.current.style.backgroundColor = SWATCH_COLORS[step.color] ?? SWATCH_COLORS.idle;
          }
          if (step.kind === 'label' && labelRef.current) {
            labelRef.current.textContent = step.label ?? '–:––';
          }
        },
      },
    );
    runRef.current = run;
    run.done.then((res) => {
      runRef.current = null;
      setRunning(false);
      setResult(res);
      if (swatchRef.current) swatchRef.current.style.backgroundColor = SWATCH_COLORS.idle;
      // Read back over the DevTools port on Zoom for Windows (b.sh js).
      window.__colorBench = res;
      // Zoom for Mac has no such port: the run reaches us through PostHog.
      trackEvent('color_bench_run', {
        lane: res.lane,
        frame: res.frame,
        overlay_mode: res.overlayMode,
        changes: res.records.length,
        spacing_ms: res.options.spacingMs,
        stopped: res.stopped,
        started_at: res.startedAt,
        summary: res.summary,
        records: res.records.map((r) => ({
          i: r.index,
          color: r.color,
          sent_at: r.sentAt,
          settle_ms: r.settledAt != null ? r.settledAt - r.sentAt : null,
          total_ms: r.timing?.total_ms ?? null,
          color_frame_ms: r.timing?.color_frame_ms ?? null,
          bg_reply_ms: r.timing?.bg_reply_ms ?? null,
          fg_reply_ms: r.timing?.fg_reply_ms ?? null,
          filter_reply_ms: r.timing?.filter_reply_ms ?? null,
          readout_lag_ms_max: r.timing?.readout_lag_ms_max ?? null,
          pipeline: r.timing?.pipeline ?? null,
        })),
      });
    });
  };

  const copy = async () => {
    if (!result) return;
    setCopied(await copyText(formatBenchReport(result)));
  };

  return (
    <div className="bg-gray-50 border border-gray-300 rounded-lg p-3 space-y-2" data-testid="color-bench">
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold text-gray-700">Colour benchmark (dev)</span>
        <span className="text-xs text-gray-500">mode: {mode}</span>
      </div>

      <div className="flex gap-2" aria-hidden="true">
        <div
          ref={swatchRef}
          data-testid="color-bench-swatch"
          className="h-24 flex-1 rounded"
          style={{ backgroundColor: SWATCH_COLORS.idle }}
        />
        <div className="h-24 w-36 rounded bg-black flex items-center justify-center">
          <span ref={labelRef} data-testid="color-bench-label" className="text-white font-mono text-4xl">–:––</span>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-2 text-xs text-gray-700">
        <label className="flex flex-col">
          Changes
          <input type="number" min="1" value={changes} disabled={running} onChange={(e) => setChanges(e.target.value)} className="w-16 border rounded px-1 py-0.5" />
        </label>
        <label className="flex flex-col">
          Every (s)
          <input type="number" min="1" value={spacingS} disabled={running} onChange={(e) => setSpacingS(e.target.value)} className="w-16 border rounded px-1 py-0.5" />
        </label>
        <label className="flex flex-col">
          Readout lane
          <select value={lane} disabled={running} onChange={(e) => setLane(e.target.value)} className="border rounded px-1 py-0.5">
            <option value="flag">as the flag says</option>
            <option value="off">off</option>
            <option value="on">on</option>
          </select>
        </label>
        <label className="flex flex-col">
          Colour frame
          <select value={frame} disabled={running} onChange={(e) => setFrame(e.target.value)} className="border rounded px-1 py-0.5">
            <option value="flag">as the flag says</option>
            <option value="off">off</option>
            <option value="on">on</option>
          </select>
        </label>
        {running ? (
          <button type="button" onClick={() => runRef.current?.stop()} className="bg-gray-700 text-white rounded px-3 py-1">Stop</button>
        ) : (
          <button type="button" onClick={start} disabled={!videoMode} className="bg-blue-600 disabled:bg-blue-300 text-white rounded px-3 py-1">Start</button>
        )}
        <button type="button" onClick={() => removeOverlay()} disabled={running} className="border rounded px-2 py-1">Clear video</button>
      </div>
      {!videoMode && <p className="text-xs text-red-700">Switch to Timer + Camera or Timer Only first.</p>}

      {result && (
        <div className="space-y-1">
          <pre data-testid="color-bench-result" className="bg-gray-900 text-gray-100 p-2 rounded font-mono text-[10px] leading-tight max-h-48 overflow-auto whitespace-pre">
            {formatBenchReport(result)}
          </pre>
          <button type="button" onClick={copy} className="text-xs underline text-gray-700">{copied ? 'Copied' : 'Copy results'}</button>
        </div>
      )}
    </div>
  );
}
