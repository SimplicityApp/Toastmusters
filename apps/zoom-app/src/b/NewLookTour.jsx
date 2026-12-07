import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { trackEvent } from '../utils/posthog';

/**
 * What changed in design B, in the order the eye meets it. Each `id` names the
 * element carrying the same `data-tour` value; a step whose element is not on
 * the page is left out. `with` names more elements the ring takes in when they
 * are there, so the card does not cover what the step talks about.
 */
export const TOUR_STEPS = Object.freeze([
  {
    id: 'tabs',
    title: 'Agenda, Timer, Report',
    body: 'The tabs are one switch at the top now. Timer is where you run the meeting.',
  },
  {
    id: 'speaker',
    title: 'Speaker and role, on the timer',
    body: "Pick who's speaking and their role right on the card. Your agenda's speakers are in the list, and you can add someone on the spot.",
  },
  {
    id: 'preview',
    with: ['swatches'],
    title: 'Your video, in small',
    body: 'This box shows what your video shows. Drag the time to move it, point at it to resize or hide it, and tap a colour below to try it on your video.',
  },
  {
    id: 'look',
    title: 'Look & sound',
    body: 'Your settings moved here: what shows on your video, the cards, sounds, and what shows between speeches. Each row opens its own sheet.',
  },
  {
    id: 'more',
    title: 'More, under ⋯',
    body: 'Roles & timing rules, clearing the timer from your video, and the how-to videos are here.',
  },
]);

const findTarget = (id) => document.querySelector(`[data-tour="${id}"]`);

/** The box around a step's element and its `with` elements, in viewport pixels. */
function measureStep(step) {
  const boxes = [step.id, ...(step.with ?? [])]
    .map(findTarget)
    .filter(Boolean)
    .map((element) => element.getBoundingClientRect());
  if (!boxes.length) return null;
  const top = Math.min(...boxes.map((box) => box.top));
  const left = Math.min(...boxes.map((box) => box.left));
  const bottom = Math.max(...boxes.map((box) => box.bottom));
  const right = Math.max(...boxes.map((box) => box.right));
  return { top, left, width: right - left, height: bottom - top };
}

// How long to wait for the Timer tab, which loads on its own, before touring
// whatever is on the page.
const WAIT_MS = 1500;
const PAD = 6;
const GAP = 12;

const TOUR_CSS = `
@keyframes new-look-tour-pulse {
  0% { box-shadow: 0 0 0 0 rgba(96, 165, 250, 0.75); }
  100% { box-shadow: 0 0 0 12px rgba(96, 165, 250, 0); }
}
.new-look-tour-spot { transition: top 0.25s ease, left 0.25s ease, width 0.25s ease, height 0.25s ease; }
.new-look-tour-ring { animation: new-look-tour-pulse 1.6s ease-out infinite; }
@media (prefers-reduced-motion: reduce) {
  .new-look-tour-spot { transition: none; }
  .new-look-tour-ring { animation: none; }
}
`;

/**
 * "Learn more" on the new-look banner: the panel dims, a ring circles one
 * change at a time, and a card beside it says what it is. Back / Next / Done,
 * the ×, Escape and the arrow keys drive it; nothing under the dim can be
 * clicked meanwhile.
 *
 * PostHog: `new_look_tour_closed` with the step reached, the step count and
 * whether it was finished.
 *
 * @param {{
 *   onClose: () => void,
 *   steps?: ReadonlyArray<{id: string, with?: string[], title: string, body: string}>,
 *   waitMs?: number,
 * }} props - `steps` and `waitMs` for tests; the app uses the defaults
 */
export default function NewLookTour({ onClose, steps: allSteps = TOUR_STEPS, waitMs = WAIT_MS }) {
  const [steps, setSteps] = useState(null);
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState(null);
  const [cardHeight, setCardHeight] = useState(180);
  const cardRef = useRef(null);
  const nextRef = useRef(null);
  const closedRef = useRef(false);

  // Wait for every target (or the timeout), then tour the ones present.
  useEffect(() => {
    const started = Date.now();
    let frame = 0;
    const settle = () => {
      const present = allSteps.filter((step) => findTarget(step.id));
      if (present.length < allSteps.length && Date.now() - started < waitMs) {
        frame = requestAnimationFrame(settle);
        return;
      }
      setSteps(present);
    };
    settle();
    return () => cancelAnimationFrame(frame);
  }, [allSteps, waitMs]);

  const finish = (how) => {
    if (closedRef.current) return;
    closedRef.current = true;
    const total = steps?.length ?? 0;
    trackEvent('new_look_tour_closed', {
      surface: 'zoom',
      step: total ? index + 1 : 0,
      steps: total,
      completed: how === 'done',
      how,
    });
    onClose();
  };

  useEffect(() => {
    if (steps && steps.length === 0) finish('empty');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [steps]);

  const step = steps?.[index] ?? null;
  const last = steps ? index === steps.length - 1 : false;

  const next = () => (last ? finish('done') : setIndex((i) => i + 1));
  const back = () => setIndex((i) => Math.max(0, i - 1));

  // Bring the target into view and follow it while the panel resizes or scrolls.
  useLayoutEffect(() => {
    if (!step) return undefined;
    const target = findTarget(step.id);
    if (!target) {
      setRect(null);
      return undefined;
    }
    target.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    const measure = () => setRect(measureStep(step));
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(target);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
      observer?.disconnect();
    };
  }, [step]);

  useLayoutEffect(() => {
    if (cardRef.current) setCardHeight(cardRef.current.offsetHeight || 180);
  }, [step, rect]);

  // Focus follows the step, and goes back where it was when the tour ends.
  useEffect(() => {
    const before = document.activeElement;
    return () => {
      if (before && before.isConnected && typeof before.focus === 'function') before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    nextRef.current?.focus({ preventScroll: true });
  }, [step]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finish('escape');
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        next();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        back();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const viewport = typeof window === 'undefined' ? 800 : window.innerHeight;
  let cardTop = GAP;
  if (rect) {
    const spaceBelow = viewport - (rect.top + rect.height + PAD);
    const spaceAbove = rect.top - PAD;
    const below = spaceBelow >= cardHeight + GAP * 2 || spaceBelow >= spaceAbove;
    cardTop = below ? rect.top + rect.height + PAD + GAP : rect.top - PAD - GAP - cardHeight;
    cardTop = Math.max(GAP, Math.min(cardTop, viewport - cardHeight - GAP));
  }

  return createPortal(
    <div className="fixed inset-0 z-[70]" data-testid="new-look-tour-layer">
      <style>{TOUR_CSS}</style>
      {rect ? (
        <div
          data-testid="new-look-tour-spot"
          className="new-look-tour-spot pointer-events-none absolute rounded-[14px]"
          style={{
            top: rect.top - PAD,
            left: rect.left - PAD,
            width: rect.width + PAD * 2,
            height: rect.height + PAD * 2,
            boxShadow: '0 0 0 9999px rgba(15, 23, 42, 0.62)',
            outline: '3px solid #60a5fa',
          }}
        >
          <div className="new-look-tour-ring absolute inset-0 rounded-[14px]" />
        </div>
      ) : (
        <div className="absolute inset-0 bg-slate-900/60" />
      )}

      {step && (
        <div
          ref={cardRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-look-tour-title"
          aria-describedby="new-look-tour-body"
          data-testid="new-look-tour"
          data-step={step.id}
          className="absolute left-3 right-3 mx-auto max-w-[360px] rounded-xl bg-white p-3.5 shadow-[0_12px_28px_rgba(15,23,42,0.3)]"
          style={{ top: cardTop }}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-blue-700">
              {index + 1} of {steps.length}
            </span>
            <button
              type="button"
              onClick={() => finish('close')}
              aria-label="Close the tour"
              className="-mr-1 rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <h2 id="new-look-tour-title" className="mt-0.5 text-[15px] font-semibold text-gray-900">
            {step.title}
          </h2>
          <p id="new-look-tour-body" className="mt-1 text-sm text-slate-600">
            {step.body}
          </p>
          <div className="mt-3 flex items-center justify-end gap-2">
            {index > 0 && (
              <button
                type="button"
                onClick={back}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
              >
                Back
              </button>
            )}
            <button
              ref={nextRef}
              type="button"
              onClick={next}
              className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-blue-700"
            >
              {last ? 'Done' : 'Next'}
            </button>
          </div>
        </div>
      )}
    </div>,
    document.body
  );
}
