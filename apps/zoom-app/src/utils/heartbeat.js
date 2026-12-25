/** How often the beat comes, and so how late a color can be noticed under it. */
const BEAT_MS = 250;

/**
 * Calls onBeat about four times a second, also while Zoom's Chat or
 * Participants covers the app. A covered page gets no animation frames, so
 * nothing that has to go on there may hang on requestAnimationFrame alone.
 *
 * Two sources, because neither is enough everywhere. The page's own timer is
 * enough in Zoom for Mac (WebKit). Chromium, which Zoom uses on Windows, holds
 * a hidden page's timers back to one a minute after five minutes, about when a
 * speech turns green; a worker's timer it leaves alone. The page's timer stays
 * for when the worker cannot load, say because a release replaced its file
 * while the app was open.
 *
 * Beats from the two overlap: onBeat must be cheap, and harmless to repeat.
 *
 * @param {() => void} onBeat
 * @returns {() => void} stops the beat
 */
export function startHeartbeat(onBeat) {
  const interval = setInterval(onBeat, BEAT_MS);
  let worker = null;
  try {
    worker = new Worker(new URL('./heartbeatWorker.js', import.meta.url), { type: 'module' });
    worker.onmessage = () => onBeat();
    worker.postMessage(BEAT_MS);
  } catch {
    // No workers here: the interval carries on alone.
  }
  return () => {
    clearInterval(interval);
    worker?.terminate();
  };
}
