import { useEffect, useRef, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { useFlag } from '../hooks/useFlag';
import { NEW_LOOK_FOR_EVERYONE_ON, setNewLookChoice, useNewLookChoice } from '../hooks/useNewLook';
import { setUserProperties, trackEvent } from '../utils/posthog';
import GuideWelcome from './GuideWelcome';

/** Device-local: the × on the "Try the new look" banner was pressed. */
export const NEW_LOOK_TRY_CLOSED_KEY = 'toastmaster_new_look_try_closed';

function readClosed() {
  try {
    return localStorage.getItem(NEW_LOOK_TRY_CLOSED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Today's panel's banner, above the tabs. While `new_look` is on: "A more
 * modern look is ready", saying it becomes everyone's timer on
 * NEW_LOOK_FOR_EVERYONE_ON, with "Try the new look" (design B on this device,
 * until it goes back or the flag goes off) and "Take the tour" (the tour of
 * this panel), for every device on today's panel. While it is off: the "New
 * here?" note (GuideWelcome), for a device that has never finished a speech.
 * A device that went back from the new look gets OldLookNote instead of either.
 *
 * Nothing until the flags are known, so a new device never sees "New here?"
 * flash up before the offer replaces it.
 *
 * PostHog: `new_look_try_shown`, `new_look_tried` (plus the person property
 * `new_look_tried`), `new_look_try_dismissed`; the tour is `guide_opened` with
 * `look: 'classic'`, `source: 'banner'`.
 *
 * @param {{
 *   onStartTour: (source: 'banner' | 'welcome') => void,
 *   tourTaken?: boolean,
 *   hideWelcome?: boolean,
 * }} props - `tourTaken` says whether the tour ran in this panel before a try
 *   or close; `hideWelcome` hides "New here?" once the tour started by itself.
 */
export default function OldLookBanner({ onStartTour, tourTaken = false, hideWelcome = false }) {
  const { enabled: tryOn, known } = useFlag('new_look');
  const choice = useNewLookChoice();

  if (!known || choice === 'old') return null;
  if (!tryOn) return <GuideWelcome onStartTour={() => onStartTour('welcome')} hidden={hideWelcome} />;
  return <TryBanner onStartTour={() => onStartTour('banner')} tourTaken={tourTaken} />;
}

function TryBanner({ onStartTour, tourTaken }) {
  const [closed, setClosed] = useState(readClosed);
  const countedRef = useRef(false);

  useEffect(() => {
    if (closed || countedRef.current) return;
    countedRef.current = true;
    trackEvent('new_look_try_shown', { surface: 'zoom' });
  }, [closed]);

  if (closed) return null;

  const handleTry = () => {
    // Sent before the switch: this panel is gone a moment later.
    trackEvent('new_look_tried', { surface: 'zoom', source: 'old_look_banner', took_tour: tourTaken });
    setUserProperties({ new_look_tried: true });
    setNewLookChoice('new');
  };

  const handleDismiss = () => {
    try {
      localStorage.setItem(NEW_LOOK_TRY_CLOSED_KEY, '1');
    } catch {
      // Storage refused: closed until the app reopens.
    }
    trackEvent('new_look_try_dismissed', { surface: 'zoom', took_tour: tourTaken });
    setClosed(true);
  };

  return (
    <section
      aria-label="Try the new look"
      data-testid="new-look-try-banner"
      className="border-b border-blue-100 bg-blue-50 px-3 py-2"
    >
      <div className="flex items-start gap-2">
        <Sparkles className="mt-0.5 h-4 w-4 flex-shrink-0 text-blue-600" aria-hidden="true" />
        <p className="min-w-0 flex-1 text-sm text-blue-900">
          <span className="font-semibold">A more modern look is ready.</span> Try it now: it becomes everyone&apos;s
          timer on {NEW_LOOK_FOR_EVERYONE_ON}.
        </p>
        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss"
          className="-mr-1 -mt-0.5 flex-shrink-0 rounded p-1 text-blue-700 hover:bg-blue-100 hover:text-blue-900"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 pl-6">
        <button
          type="button"
          onClick={handleTry}
          className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700"
        >
          Try the new look
        </button>
        <button
          type="button"
          onClick={onStartTour}
          className="text-xs font-medium text-blue-800 underline hover:text-blue-950"
        >
          Take the tour
        </button>
      </div>
    </section>
  );
}
