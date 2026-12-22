import { describe, it, expect } from 'vitest';
import { colorName, colorEvents, matchChanges, analyzeCapture, formatAnalysis, parseCapture } from './colorBenchAnalysis.mjs';

// The panel's swatch colours and the built-in cards' corners, as captured.
const SWATCH = { green: [22, 163, 74], yellow: [234, 179, 8], red: [220, 38, 38], blue: [37, 99, 235], idle: [17, 24, 39] };
const CARD = { green: [45, 142, 83], yellow: [206, 209, 147], red: [167, 57, 61], blue: [45, 78, 102] };
const FRAME_MS = 1000 / 30;

/**
 * A synthetic capture: the swatch changes colour at each ask; the video shows
 * the card `delay(ask)` ms later, with one blended frame on the way; the app's
 * readout changes every second and the video's follows `readoutLag` ms later,
 * except during `stalls` ([from, to] ms), when it freezes. With `heldUp`, the
 * page is busy at each ask, so its swatch and readout repaint that much later.
 */
function capture({ asks, delay, readoutLag = 80, stalls = [], heldUp = 0, durationMs }) {
  const frames = [];
  for (let n = 0; n * FRAME_MS <= durationMs; n += 1) {
    const t = n * FRAME_MS;
    const lastAsk = [...asks].reverse().find((a) => a.at + heldUp <= t);
    const swatch = lastAsk ? SWATCH[lastAsk.color] : SWATCH.idle;
    const shown = [...asks].reverse().find((a) => a.at + delay(a) <= t);
    const blending = asks.find((a) => t >= a.at + delay(a) - FRAME_MS && t < a.at + delay(a));
    let video = shown ? CARD[shown.color] : CARD.blue;
    if (blending) video = video.map((v, i) => Math.round((v + CARD[blending.color][i]) / 2));
    const second = Math.floor(t / 1000);
    const late = (s) => (asks.some((a) => a.at === s * 1000) ? heldUp : 0);
    const painted = second * 1000 + late(second);
    const ld = second > 0 && painted <= t && painted > t - FRAME_MS ? 40 : 0.5;
    const tr = t - readoutLag;
    const rSecond = Math.floor(tr / 1000);
    const stalled = stalls.some(([a, b]) => tr >= a && tr < b);
    const rd = !stalled && tr > 0 && Math.floor((tr - FRAME_MS) / 1000) < rSecond ? 35 : 0.7;
    frames.push({ t, swatch, video, ld, rd });
  }
  return frames;
}

describe('colorName', () => {
  it('names the swatch colours and the built-in cards, pale yellow and dark blue included', () => {
    for (const c of ['green', 'yellow', 'red', 'blue']) {
      expect(colorName(SWATCH[c])).toBe(c);
      expect(colorName(CARD[c])).toBe(c);
    }
  });

  it('names nothing that is dark, grey or white', () => {
    expect(colorName(SWATCH.idle)).toBeNull();
    expect(colorName([128, 128, 130])).toBeNull();
    expect(colorName([250, 250, 250])).toBeNull();
  });
});

describe('colorEvents and matchChanges', () => {
  it('ignores a single in-between frame and times a change at its first frame', () => {
    const frames = [
      { t: 0, v: CARD.green }, { t: 33, v: CARD.green }, { t: 66, v: CARD.yellow }, { t: 100, v: CARD.red }, { t: 133, v: CARD.red }, { t: 166, v: CARD.red },
    ];
    expect(colorEvents(frames, 'v')).toEqual([{ t: 100, from: 'green', to: 'red' }]);
  });

  it('leaves a change the video never showed unmatched rather than borrowing the next round', () => {
    const swatch = [{ t: 0, to: 'green' }, { t: 1000, to: 'yellow' }, { t: 2000, to: 'green' }];
    const video = [{ t: 500, to: 'green' }, { t: 2600, to: 'green' }];
    expect(matchChanges(swatch, video).map((m) => m.delayMs)).toEqual([500, null, 600]);
  });
});

describe('analyzeCapture', () => {
  const asks = ['green', 'yellow', 'red', 'blue', 'green', 'yellow'].map((color, i) => ({ color, at: 2000 + i * 6000 }));

  it('measures each colour change to within a frame', () => {
    const delays = { green: 1900, yellow: 2100, red: 400, blue: 3000 };
    const a = analyzeCapture(capture({ asks, delay: (x) => delays[x.color], durationMs: 40000 }));
    expect(a.changes.map((m) => m.color)).toEqual(asks.map((x) => x.color));
    a.changes.forEach((m) => expect(Math.abs(m.delayMs - delays[m.color])).toBeLessThanOrEqual(FRAME_MS + 1));
    expect(a.unmatched).toBe(0);
    expect(a.colorDelayMs.n).toBe(6);
    expect(a.frameMs.p50).toBeCloseTo(FRAME_MS, 0);
  });

  it('sees the readout freeze at a card change and keep up elsewhere', () => {
    // The readout freezes for the 2 s the green card takes, as #266 describes.
    const a = analyzeCapture(capture({ asks, delay: () => 2000, stalls: [[2000, 4000]], durationMs: 40000 }));
    expect(a.readout.gapMs.p50).toBeCloseTo(1000, -2);
    expect(a.readout.gapMs.max).toBeGreaterThanOrEqual(2900);
    expect(a.changes[0].readoutStallMs).toBeGreaterThanOrEqual(2900);
    expect(a.changes[1].readoutStallMs).toBeLessThanOrEqual(1100);
    expect(a.readout.lagLowerBoundMs.p50).toBeLessThanOrEqual(120);
    expect(a.readout.videoUpdates).toBeLessThan(a.readout.labelUpdates);
  });

  it("times a change from the app's send when the page was too busy to repaint its swatch", () => {
    // A colour frame: on the video after 130 ms, while encoding it holds the panel up for 200.
    const frames = capture({ asks, delay: () => 130, heldUp: 200, durationMs: 40000 });
    const records = asks.map((x, i) => ({ i, color: x.color, sent_at: 1797959306516 + x.at }));
    const fromSend = analyzeCapture(frames, { records });
    expect(fromSend.reference).toBe('send');
    expect(fromSend.colorDelayMs.n).toBe(6);
    expect(Math.abs(fromSend.colorDelayMs.p50 - 130)).toBeLessThanOrEqual(2 * FRAME_MS);
    expect(Math.abs(fromSend.colorDelayMs.max - 130)).toBeLessThanOrEqual(2 * FRAME_MS);
    expect(formatAnalysis(fromSend, { records })).toMatch(/Colour change delay from the app's send \(ms\) \| 6 \|/);
    // The swatch alone gets it wrong: 24 s, the same colour's next round, or nothing.
    const fromSwatch = analyzeCapture(frames);
    expect(fromSwatch.reference).toBe('swatch');
    expect(fromSwatch.changes.every((m) => m.delayMs == null || m.delayMs < 34 || m.delayMs > 10000)).toBe(true);
  });

  it('goes by the swatch when the records do not carry send times or do not fit the capture', () => {
    const frames = capture({ asks, delay: () => 500, durationMs: 40000 });
    const plain = asks.map((x, i) => ({ i, color: x.color, settle_ms: 480 }));
    expect(analyzeCapture(frames, { records: plain }).reference).toBe('swatch');
    const noLabel = frames.map((f) => ({ ...f, ld: 0.5 }));
    const records = asks.map((x, i) => ({ i, color: x.color, sent_at: 5000 + x.at }));
    expect(analyzeCapture(noLabel, { records }).reference).toBe('swatch');
  });

  it('works without readout regions', () => {
    const frames = capture({ asks, delay: () => 500, durationMs: 40000 }).map(({ t, swatch, video }) => ({ t, swatch, video }));
    const a = analyzeCapture(frames);
    expect(a.readout).toBeNull();
    expect(a.colorDelayMs.p50).toBeGreaterThanOrEqual(500 - FRAME_MS);
  });
});

describe('formatAnalysis and parseCapture', () => {
  it('reports the summary and each change, with the app records beside them', () => {
    const asks = [{ color: 'green', at: 1000 }, { color: 'yellow', at: 4000 }];
    const text = capture({ asks, delay: () => 1000, durationMs: 8000 }).map((f) => JSON.stringify(f)).join('\n');
    const { frames, meta } = parseCapture(`${JSON.stringify({ meta: { source: 'mac' } })}\n${text}\n`);
    expect(meta).toEqual({ source: 'mac' });
    const report = formatAnalysis(analyzeCapture(frames), { records: [{ i: 0, color: 'green', settle_ms: 950, bg_reply_ms: 930 }] });
    expect(report).toMatch(/\| Colour change delay \(ms\) \| 2 \|/);
    // About 1000 ms: the blended frame before the change can already read green.
    expect(report).toMatch(/\| 0 \| green \| (9[6-9]\d|10[0-3]\d) \| .* \| 950 \| – \| 930 \|/);
  });
});

describe('markObscured', () => {
  it('leaves out a change whose video patch showed the room around it, and keeps the clear ones', () => {
    const asks = ['green', 'yellow', 'red'].map((color, i) => ({ color, at: 2000 + i * 6000 }));
    const frames = capture({ asks, delay: () => 500, durationMs: 20000 }).map((f) =>
      // Zoom shows the raw room over the patch from 7.8 s to 9.0 s: yellow (asked at 8 s) is hidden.
      (f.t >= 7800 && f.t < 9000 ? { ...f, video: [82, 80, 78] } : f));
    const a = analyzeCapture(frames);
    expect(a.changes.map((m) => m.obscured)).toEqual([false, true, false]);
    expect(a.obscured).toBe(1);
    expect(a.colorDelayMs.n).toBe(2);
    expect(formatAnalysis(a)).toMatch(/\| 1 \| yellow \| covered \(/);
  });
});
