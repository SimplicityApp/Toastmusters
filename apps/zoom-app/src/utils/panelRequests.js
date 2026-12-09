import { useEffect, useRef } from 'react';

/**
 * Ask the panel to open one of its own parts from anywhere: chiefly the Pro
 * sheet's "Open" buttons and its "Take the Pro tour". The Pro sheet is a leaf
 * opened from a dozen places, and the part it names belongs to a shell (a tab,
 * the rules sheet, the tour) or to a tab that may not be on screen yet (the
 * Sounds and Cards sheets live in the Timer tab). So a request waits until a
 * part that handles it takes it, and the shell only switches to the right tab
 * on the way.
 *
 * Parts: 'sounds', 'cards', 'rules', 'agenda', 'poll', 'pro-tour'.
 */

let pending = null;
const listeners = new Set();

/** Ask for a part of the panel. A newer request replaces one not yet taken. */
export function requestPanel(part) {
  pending = part;
  [...listeners].forEach((listener) => {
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

export function subscribePanelRequests(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetPanelRequestsForTests() {
  pending = null;
  listeners.clear();
}

/**
 * Act on requests for `parts`: one waiting when the component mounts, and any
 * that come while it is on screen.
 *
 * @param {string[]} parts
 * @param {(part: string) => void} onRequest
 * @param {{ take?: boolean }} [options] - `take: false` acts but leaves the
 *   request for the part that opens it (a shell switching to the Timer tab for
 *   the Sounds sheet the tab will open)
 */
export function usePanelRequest(parts, onRequest, { take = true } = {}) {
  const handler = useRef(onRequest);
  handler.current = onRequest;
  const key = parts.join(',');
  useEffect(() => {
    const list = key.split(',');
    const run = () => {
      const part = take ? takePanelRequest(list) : list.includes(peekPanelRequest()) ? peekPanelRequest() : null;
      if (part) handler.current(part);
    };
    run();
    return subscribePanelRequests(run);
  }, [key, take]);
}
