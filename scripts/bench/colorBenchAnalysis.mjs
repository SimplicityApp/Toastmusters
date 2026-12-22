// Analysis of a colour benchmark capture (see the zoom-app-testing skill,
// references/bench.md). A capture is one record per screen frame:
//
//   { t, swatch: [r,g,b], video: [r,g,b], ld, rd }
//
// t is the frame's time in ms; swatch and video are the mean colours of the
// app's reference swatch and of a patch of card background on the video; ld and
// rd are how much the digits of the app's reference readout and of the readout
// on the video changed since the previous frame (mean change in whiteness,
// max(0, min(r,g,b) - 160), which white digits have and card colours don't).
// Both sides of each comparison come from the same frame, so no clock needs
// syncing: the delay is just how many frames the video trails the swatch.
//
// That holds only while the page can repaint the swatch at once. Encoding a
// colour frame (color_frame) keeps it busy, and the swatch then shows up with
// the video or after it. Given the app's records, sendEvents() starts each
// change from the moment the app sent it instead.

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
 * The colour changes at the moment the app sent them, in the capture's time,
 * or null when the records can't be lined up with the capture. The two clocks
 * are tied by the reference readout at the seconds with no colour change,
 * where every variant does the same small push. The first swatch says which
 * second is which; it can only be late, so the readout is looked for before it.
 * @param {number[]} labelInstants - Capture times the reference readout changed
 * @param {Array<{t: number, to: string|null}>} swatchEvents
 * @param {Array<Object>} records - The app's records, with sent_at or sentAt
 * @returns {Array<{t: number, to: string}>|null}
 */
export function sendEvents(labelInstants, swatchEvents, records) {
  const sent = (records ?? []).map((r) => ({ to: r.color, at: Number(r.sent_at ?? r.sentAt) }));
  if (sent.length === 0 || sent.some((s) => !s.to || !(s.at > 0))) return null;
  const first = swatchEvents.find((e) => e.to === sent[0].to);
  if (!first) return null;
  const rough = first.t - sent[0].at;
  const quiet = [];
  sent.forEach((s, i) => {
    const next = sent[i + 1]?.at ?? s.at + 3000;
    for (let at = s.at + 1000; at < next - 500; at += 1000) quiet.push(at);
  });
  const offsets = quiet
    .map((at) => labelInstants.find((t) => t - at > rough - 850 && t - at < rough + 150))
    .map((t, i) => (t == null ? null : t - quiet[i]))
    .filter((d) => d != null);
  if (offsets.length === 0 || offsets.length < quiet.length / 2) return null;
  const offset = percentile(offsets, 50);
  return sent.map((s) => ({ t: s.at + offset, to: s.to }));
}

/**
 * Mark the changes whose video patch showed no card colour for a while between
 * the ask and the change showing: something covered it (a person, or Zoom's
 * person detection taking the whole frame for foreground, which it does with
 * nobody in the chair). Their time says when the patch came back, not when the
 * card arrived, so the stats leave them out. A frame or two of no colour is
 * just the switch itself.
 */
export function markObscured(matches, frames, { maxHiddenMs = 100 } = {}) {
  for (const m of matches) {
    const end = m.videoAt ?? m.swatchAt + 3000;
    let hidden = 0;
    for (let i = 1; i < frames.length; i += 1) {
      const f = frames[i];
      if (f.t <= m.swatchAt || f.t > end) continue;
      if (colorName(frames[i - 1].video) == null) hidden += f.t - Math.max(frames[i - 1].t, m.swatchAt);
    }
    m.obscured = hidden > maxHiddenMs;
  }
  return matches;
}

/**
 * The frames where a readout changed: a diff score well above the region's
 * own noise, counted once per run of frames above it.
 * @returns {number[]} times
 */
export function changeInstants(frames, key, { threshold } = {}) {
  // Most frames change nothing at all, so the median is the noise floor; a
  // digit change moves the whiteness score by 1 or more.
  const scores = frames.map((f) => f[key]).filter((s) => Number.isFinite(s));
  const noise = percentile(scores, 50) ?? 0;
  const limit = threshold ?? Math.max(0.5, noise * 6);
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
 * @param {{minStable?: number, records?: Array<Object>}} [options] - With the
 *   app's records, delays run from its send times (see sendEvents)
 */
export function analyzeCapture(frames, options = {}) {
  const ordered = [...frames].filter((f) => Number.isFinite(f.t)).sort((a, b) => a.t - b.t);
  const dts = [];
  for (let i = 1; i < ordered.length; i += 1) dts.push(ordered[i].t - ordered[i - 1].t);
  const swatchEvents = colorEvents(ordered, 'swatch', options);
  const videoEvents = colorEvents(ordered, 'video', options);
  const labelInstants = changeInstants(ordered, 'ld');
  const sent = sendEvents(labelInstants, swatchEvents, options.records);
  const matches = markObscured(matchChanges(sent ?? swatchEvents, videoEvents), ordered);
  const clear = matches.filter((m) => !m.obscured);
  const hasReadout = ordered.some((f) => Number.isFinite(f.rd));
  let readout = null;
  if (hasReadout) {
    // Only while the run counts: after its last second the readout is taken
    // down, and the silence that follows is not a stall.
    const labels = labelInstants;
    const from = labels.length ? labels[0] - 500 : -Infinity;
    const to = labels.length ? labels.at(-1) + 1500 : Infinity;
    readout = readoutStats(labels, changeInstants(ordered, 'rd').filter((t) => t >= from && t <= to), matches);
  }
  if (readout) matches.forEach((m, i) => { m.readoutStallMs = readout.stallPerChange[i]; });
  return {
    frames: ordered.length,
    durationMs: ordered.length ? ordered.at(-1).t - ordered[0].t : 0,
    frameMs: stats(dts),
    reference: sent ? 'send' : 'swatch',
    changes: matches,
    obscured: matches.filter((m) => m.obscured).length,
    unmatched: clear.filter((m) => m.delayMs == null).length,
    colorDelayMs: stats(clear.map((m) => m.delayMs)),
    byColor: Object.fromEntries(['green', 'yellow', 'red', 'blue'].map((c) => [c, stats(clear.filter((m) => m.color === c).map((m) => m.delayMs))])),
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
  lines.push(`| Colour change delay${a.reference === 'send' ? " from the app's send" : ''} (ms) | ${a.colorDelayMs.n} | ${fmt(a.colorDelayMs.p50)} | ${fmt(a.colorDelayMs.p90)} | ${fmt(a.colorDelayMs.max)} |`);
  if (a.readout) {
    lines.push(`| Readout: gap between updates (ms) | ${a.readout.gapMs.n} | ${fmt(a.readout.gapMs.p50)} | ${fmt(a.readout.gapMs.p90)} | ${fmt(a.readout.gapMs.max)} |`);
    lines.push(`| Readout: lag, lower bound (ms) | ${a.readout.lagLowerBoundMs.n} | ${fmt(a.readout.lagLowerBoundMs.p50)} | ${fmt(a.readout.lagLowerBoundMs.p90)} | ${fmt(a.readout.lagLowerBoundMs.max)} |`);
  }
  lines.push('');
  if (a.obscured) lines.push(`${a.obscured} of ${a.changes.length} change(s) left out: the video patch showed no card colour around them (covered, or Zoom took the whole frame for the person), so their time says when it came back, not when the card arrived. Marked "covered" below.`, '');
  if (a.unmatched) lines.push(`${a.unmatched} change(s) never showed on the video in their own colour before it was asked for again.`, '');
  if (a.readout) lines.push(`Readout updates: ${a.readout.labelUpdates} in the app, ${a.readout.videoUpdates} on the video.`, '');
  const withApp = Array.isArray(records) && records.length > 0;
  lines.push(withApp
    ? '| # | colour | on video (ms) | readout stall (ms) | app: settle | total | bg reply | fg reply | readout lag max |'
    : '| # | colour | on video (ms) | readout stall (ms) |');
  lines.push(withApp ? '|---|---|---|---|---|---|---|---|---|' : '|---|---|---|---|');
  a.changes.forEach((m, i) => {
    const row = [i, m.color, m.obscured ? `covered (${fmt(m.delayMs)})` : fmt(m.delayMs), fmt(m.readoutStallMs)];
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
