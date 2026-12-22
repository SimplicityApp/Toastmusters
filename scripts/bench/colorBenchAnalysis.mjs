// Analysis of a colour benchmark capture (see the zoom-app-testing skill,
// references/bench.md). A capture is one record per screen frame:
//
//   { t, swatch: [r,g,b], video: [r,g,b], ld, rd }
//
// t is the frame's time in ms; swatch and video are the mean colours of the
// app's reference swatch and of a patch of card background on the video; ld and
// rd are how much the app's reference readout and the readout on the video
// changed since the previous frame (mean absolute grey difference, 0-255).
// Both sides of each comparison come from the same frame, so no clock needs
// syncing: the delay is just how many frames the video trails the swatch.

/** Nearest-rank percentile of the finite numbers, or null. */
export function percentile(values, p) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  return sorted[Math.max(1, Math.ceil((p / 100) * sorted.length)) - 1];
}

export function stats(values) {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length === 0) return { n: 0, p50: null, p90: null, max: null };
  return { n: v.length, p50: percentile(v, 50), p90: percentile(v, 90), max: Math.max(...v) };
}

/**
 * Which card colour a mean colour is, by hue, or null for anything that is not
 * one (dark, grey, white, the person in front of the camera). Loose enough for
 * the built-in cards, whose yellow is pale (about 206,209,147) and whose blue
 * is dark (about 45,78,102).
 * @param {number[]} rgb
 * @returns {'red'|'yellow'|'green'|'blue'|null}
 */
export function colorName(rgb) {
  if (!Array.isArray(rgb) || rgb.length < 3) return null;
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max < 50) return null;
  const sat = (max - min) / max;
  if (sat < 0.2) return null;
  const d = max - min;
  let h;
  if (max === r) h = 60 * (((g - b) / d) % 6);
  else if (max === g) h = 60 * ((b - r) / d + 2);
  else h = 60 * ((r - g) / d + 4);
  if (h < 0) h += 360;
  if (h < 20 || h >= 330) return 'red';
  if (h < 80) return 'yellow';
  if (h < 170) return 'green';
  if (h < 260) return 'blue';
  return null;
}

/**
 * When the region's colour changed: one event per new colour that held for
 * minStable frames, timed at its first frame. Brief in-between colours (a
 * cross-fade, a hand passing) never hold long enough to count.
 * @returns {Array<{t: number, from: string|null, to: string|null}>}
 */
export function colorEvents(frames, key, { minStable = 2 } = {}) {
  const events = [];
  let current;
  let started = false;
  let candidate = null;
  let candidateAt = null;
  let count = 0;
  for (const frame of frames) {
    const name = colorName(frame[key]);
    if (!started) {
      started = true;
      current = name;
      continue;
    }
    if (name === current) {
      count = 0;
      candidate = null;
      continue;
    }
    if (count === 0 || name !== candidate) {
      candidate = name;
      candidateAt = frame.t;
      count = 1;
    } else {
      count += 1;
    }
    if (count >= minStable) {
      events.push({ t: candidateAt, from: current, to: candidate });
      current = candidate;
      count = 0;
      candidate = null;
    }
  }
  return events;
}

/**
 * Pair each swatch change with the first video change to the same colour after
 * it, and before the swatch next asks for that colour again (so a change the
 * video never showed stays unmatched instead of borrowing the next round's).
 * @returns {Array<{color: string, swatchAt: number, videoAt: number|null, delayMs: number|null}>}
 */
export function matchChanges(swatchEvents, videoEvents, { earlyMs = 50 } = {}) {
  const asks = swatchEvents.filter((e) => e.to);
  const used = new Set();
  return asks.map((ask, i) => {
    const again = asks.slice(i + 1).find((later) => later.to === ask.to);
    const until = again ? again.t : Infinity;
    const idx = videoEvents.findIndex(
      (v, k) => !used.has(k) && v.to === ask.to && v.t >= ask.t - earlyMs && v.t < until,
    );
    if (idx < 0) return { color: ask.to, swatchAt: ask.t, videoAt: null, delayMs: null };
    used.add(idx);
    const videoAt = videoEvents[idx].t;
    return { color: ask.to, swatchAt: ask.t, videoAt, delayMs: Math.max(0, videoAt - ask.t) };
  });
}

/**
 * The frames where a readout changed: a diff score well above the region's
 * own noise, counted once per run of frames above it.
 * @returns {number[]} times
 */
export function changeInstants(frames, key, { threshold } = {}) {
  const scores = frames.map((f) => f[key]).filter((s) => Number.isFinite(s));
  const nonZero = scores.filter((s) => s > 0);
  const noise = percentile(nonZero, 50) ?? 0;
  const limit = threshold ?? Math.max(3, noise * 6);
  const instants = [];
  let above = false;
  for (const frame of frames) {
    const s = frame[key];
    if (!Number.isFinite(s)) continue;
    if (s > limit) {
      if (!above) instants.push(frame.t);
      above = true;
    } else {
      above = false;
    }
  }
  return instants;
}

/**
 * How the readout on the video kept up. Without reading the digits, two
 * measures: the gaps between its updates (about 1000 ms when it keeps up; a
 * stall behind a card push shows as one long gap), and for each update how
 * long the newest reference readout had already been showing (a lower bound on
 * its lag, since an update may still show an older second).
 */
export function readoutStats(labelInstants, readoutInstants, matches) {
  const gaps = [];
  for (let i = 1; i < readoutInstants.length; i += 1) gaps.push(readoutInstants[i] - readoutInstants[i - 1]);
  const lags = [];
  let j = 0;
  for (const t of readoutInstants) {
    while (j + 1 < labelInstants.length && labelInstants[j + 1] <= t) j += 1;
    if (labelInstants[j] != null && labelInstants[j] <= t) lags.push(t - labelInstants[j]);
  }
  // The longest gap in the video readout that overlaps each colour change:
  // #266's AC-1 asks for none over 1200 ms.
  const stallAt = (m) => {
    const end = m.videoAt ?? m.swatchAt + 5000;
    let worst = null;
    for (let i = 1; i < readoutInstants.length; i += 1) {
      const a = readoutInstants[i - 1];
      const b = readoutInstants[i];
      if (b >= m.swatchAt && a <= end) worst = Math.max(worst ?? 0, b - a);
    }
    return worst;
  };
  return {
    labelUpdates: labelInstants.length,
    videoUpdates: readoutInstants.length,
    gapMs: stats(gaps),
    lagLowerBoundMs: stats(lags),
    stallPerChange: matches.map(stallAt),
  };
}

/**
 * The whole analysis of one capture.
 * @param {Array<Object>} frames
 * @param {{minStable?: number}} [options]
 */
export function analyzeCapture(frames, options = {}) {
  const ordered = [...frames].filter((f) => Number.isFinite(f.t)).sort((a, b) => a.t - b.t);
  const dts = [];
  for (let i = 1; i < ordered.length; i += 1) dts.push(ordered[i].t - ordered[i - 1].t);
  const swatchEvents = colorEvents(ordered, 'swatch', options);
  const videoEvents = colorEvents(ordered, 'video', options);
  const matches = matchChanges(swatchEvents, videoEvents);
  const hasReadout = ordered.some((f) => Number.isFinite(f.rd));
  const readout = hasReadout
    ? readoutStats(changeInstants(ordered, 'ld'), changeInstants(ordered, 'rd'), matches)
    : null;
  if (readout) matches.forEach((m, i) => { m.readoutStallMs = readout.stallPerChange[i]; });
  return {
    frames: ordered.length,
    durationMs: ordered.length ? ordered.at(-1).t - ordered[0].t : 0,
    frameMs: stats(dts),
    changes: matches,
    unmatched: matches.filter((m) => m.delayMs == null).length,
    colorDelayMs: stats(matches.map((m) => m.delayMs)),
    byColor: Object.fromEntries(['green', 'yellow', 'red', 'blue'].map((c) => [c, stats(matches.filter((m) => m.color === c).map((m) => m.delayMs))])),
    readout,
  };
}

const fmt = (v) => (v == null ? '–' : String(Math.round(v)));

/**
 * A markdown report of an analysis, with the app's own records beside each
 * change when given (the panel's window.__colorBench or color_bench_run).
 */
export function formatAnalysis(analysis, { title = 'Colour benchmark', records = null } = {}) {
  const a = analysis;
  const lines = [`## ${title}`, ''];
  lines.push(`${a.frames} frames over ${(a.durationMs / 1000).toFixed(1)} s, a frame every ${fmt(a.frameMs.p50)} ms (worst ${fmt(a.frameMs.max)} ms): times below are good to about one frame.`);
  lines.push('');
  lines.push('| On the video | n | p50 | p90 | max |');
  lines.push('|---|---|---|---|---|');
  lines.push(`| Colour change delay (ms) | ${a.colorDelayMs.n} | ${fmt(a.colorDelayMs.p50)} | ${fmt(a.colorDelayMs.p90)} | ${fmt(a.colorDelayMs.max)} |`);
  if (a.readout) {
    lines.push(`| Readout: gap between updates (ms) | ${a.readout.gapMs.n} | ${fmt(a.readout.gapMs.p50)} | ${fmt(a.readout.gapMs.p90)} | ${fmt(a.readout.gapMs.max)} |`);
    lines.push(`| Readout: lag, lower bound (ms) | ${a.readout.lagLowerBoundMs.n} | ${fmt(a.readout.lagLowerBoundMs.p50)} | ${fmt(a.readout.lagLowerBoundMs.p90)} | ${fmt(a.readout.lagLowerBoundMs.max)} |`);
  }
  lines.push('');
  if (a.unmatched) lines.push(`${a.unmatched} change(s) never showed on the video in their own colour before it was asked for again.`, '');
  if (a.readout) lines.push(`Readout updates: ${a.readout.labelUpdates} in the app, ${a.readout.videoUpdates} on the video.`, '');
  const withApp = Array.isArray(records) && records.length > 0;
  lines.push(withApp
    ? '| # | colour | on video (ms) | readout stall (ms) | app: settle | total | bg reply | fg reply | readout lag max |'
    : '| # | colour | on video (ms) | readout stall (ms) |');
  lines.push(withApp ? '|---|---|---|---|---|---|---|---|---|' : '|---|---|---|---|');
  a.changes.forEach((m, i) => {
    const row = [i, m.color, fmt(m.delayMs), fmt(m.readoutStallMs)];
    if (withApp) {
      const r = records.find((x) => (x.i ?? x.index) === i && x.color === m.color) ?? null;
      const t = r?.timing ?? r ?? {};
      const settle = r ? (r.settle_ms ?? (r.settledAt != null ? r.settledAt - r.sentAt : null)) : null;
      row.push(fmt(settle), fmt(t.total_ms), fmt(t.bg_reply_ms), fmt(t.fg_reply_ms), fmt(t.readout_lag_ms_max));
    }
    lines.push(`| ${row.join(' | ')} |`);
  });
  return lines.join('\n');
}

/** Parse a capture file: JSON lines, the first optionally {meta}. */
export function parseCapture(text) {
  let meta = null;
  const frames = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (row.meta) meta = row.meta;
    else frames.push(row);
  }
  return { meta, frames };
}
