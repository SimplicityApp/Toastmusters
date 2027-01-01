import { useLayoutEffect, useRef } from 'react';

/**
 * Ask the panel to open one of its own parts from anywhere: chiefly the Pro
 * sheet's "Open" buttons and its "Take the Pro tour". The Pro sheet is a leaf
 * opened from a dozen places, and the part it names belongs to a shell (a tab,
 * the rules sheet, the tour) or to a tab that may not be on screen yet (the
 * Sounds and Cards sheets live in the Timer tab). So a request waits until a
 * part that handles it takes it, and the shell only switches to the right tab
 * on the way.
 *
 * The shell hears a request before any part can take it, whatever order they
 * mounted in, and a tab hears it only while it is on screen. React keeps a tab
 * hidden while the next one's code loads, and cleans up its plain effects a
 * moment after the next one is drawn. If that tab took the request, the shell
 * would never switch back to it, or the sheet would be lost with it (#373).
 *
 * Parts: 'sounds', 'cards', 'rules', 'agenda', 'poll', 'pro-tour'.
 */

let pending = null;
/** Act on a request and leave it waiting: the shells. They hear it first. */
const watchers = new Set();
/** May take the request. */
const listeners = new Set();

/** Ask for a part of the panel. A newer request replaces one not yet taken. */
export function requestPanel(part) {
  pending = part;
  [...watchers, ...listeners].forEach((listener) => {
    try {
      listener(part);
    } catch (error) {
      console.error('Panel request listener failed:', error);
    }
  });
}

/** The waiting request, if it is one of `parts`, taken so nothing else acts on it. */
export function takePanelRequest(parts) {
  if (!pending || !parts.includes(pending)) return null;
  const part = pending;
  pending = null;
  return part;
}

/** The waiting request, left waiting. */
export function peekPanelRequest() {
  return pending;
}

/** `watch: true` for a listener that never takes the request, so it hears it first. */
export function subscribePanelRequests(listener, { watch = false } = {}) {
  const group = watch ? watchers : listeners;
  group.add(listener);
  return () => group.delete(listener);
}

export function resetPanelRequestsForTests() {
  pending = null;
  watchers.clear();
  listeners.clear();
}

/**
 * Act on requests for `parts`: one waiting when the component mounts, and any
 * that come while it is on screen.
 *
 * @param {string[]} parts
 * @param {(part: string) => void} onRequest
 * @param {{ take?: boolean }} [options] - `take: false` acts first and leaves
 *   the request for the part that opens it (a shell switching to the Timer tab for
 *   the Sounds sheet the tab will open)
 */
export function usePanelRequest(parts, onRequest, { take = true } = {}) {
  const handler = useRef(onRequest);
  handler.current = onRequest;
  const key = parts.join(',');
  // A layout effect, because React drops it as it hides or removes the tab. A
  // plain one goes on listening while the tab is hidden, and for a moment after
  // it is gone, and would take the request from the tab that can show it (#373).
  useLayoutEffect(() => {
    const list = key.split(',');
    const run = () => {
      const part = take ? takePanelRequest(list) : list.includes(peekPanelRequest()) ? peekPanelRequest() : null;
      if (part) handler.current(part);
    };
    run();
    return subscribePanelRequests(run, { watch: !take });
  }, [key, take]);
}
