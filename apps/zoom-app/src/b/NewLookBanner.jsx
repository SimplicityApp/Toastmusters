import { useEffect, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { recordNewLookRevert } from '@toastmaster-timer/shared';
import { setUserProperties, trackEvent } from '../utils/posthog';
import { NEW_LOOK_FOR_EVERYONE_ON, setNewLookChoice } from '../hooks/useNewLook';

/** Device-local: the × on the banner was pressed. */
export const NEW_LOOK_BANNER_CLOSED_KEY = 'toastmaster_new_look_banner_closed';

function readClosed() {
  try {
    return localStorage.getItem(NEW_LOOK_BANNER_CLOSED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Design B's welcome, above the top row: the new look is in, with "Learn more"
 * (the tour of what moved) and "Revert to old look" (today's panel on this
 * device; the old look offers the way back, OldLookNote). It replaces the
 * one-line "New look:" announcement, which had no room for two buttons.
 *
 * PostHog: `new_look_banner_shown`, `new_look_learn_more_clicked`,
 * `new_look_reverted` (plus the person property `new_look_reverted`) and
 * `new_look_banner_dismissed`, so a dashboard can show how many of those who
 * saw it took the tour, and how many went back.
 *
 * @param {{onLearnMore: () => void, tourTaken?: boolean}} props
 *   `tourTaken` says whether the tour ran in this panel before a revert or close.
 */
export default function NewLookBanner({ onLearnMore, tourTaken = false }) {
  const [closed, setClosed] = useState(readClosed);

  useEffect(() => {
    if (!closed) trackEvent('new_look_banner_shown', { surface: 'zoom' });
    // Once per panel open, not again when the × hides it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (closed) return null;

  const handleLearnMore = () => {
    trackEvent('new_look_learn_more_clicked', { surface: 'zoom' });
    onLearnMore();
  };

  const handleRevert = () => {
    // The second switch back brings "What made you switch back?" on today's panel.
    const reverts = recordNewLookRevert();
    // Sent before the switch: this panel is gone a moment later.
    trackEvent('new_look_reverted', { surface: 'zoom', source: 'banner', took_tour: tourTaken, revert_count: reverts });
    setUserProperties({ new_look_reverted: true });
    setNewLookChoice('old');
  };

  const handleDismiss = () => {
    try {
      localStorage.setItem(NEW_LOOK_BANNER_CLOSED_KEY, '1');
    } catch {
      // Storage refused: closed until the app reopens.
    }
    trackEvent('new_look_banner_dismissed', { surface: 'zoom', took_tour: tourTaken });
    setClosed(true);
  };

  return (
    <section
      aria-label="New look"
      data-testid="new-look-banner"
      className="border-b border-blue-100 bg-blue-50 px-3 py-2"
    >
      <div className="flex items-start gap-2">
        <Sparkles className="mt-0.5 h-4 w-4 flex-shrink-0 text-blue-600" aria-hidden="true" />
        <p className="min-w-0 flex-1 text-sm text-blue-900">
          <span className="font-semibold">The new look is in.</span> A cleaner, more modern timer, for
          everyone from {NEW_LOOK_FOR_EVERYONE_ON}.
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
          onClick={handleLearnMore}
          className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700"
        >
          Learn more
        </button>
        <button
          type="button"
          onClick={handleRevert}
          className="text-xs font-medium text-blue-800 underline hover:text-blue-950"
        >
          Revert to old look
        </button>
      </div>
    </section>
  );
}
