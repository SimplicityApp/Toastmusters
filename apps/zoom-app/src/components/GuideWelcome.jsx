import { useEffect, useRef, useState } from 'react';
import { AnnouncementBanner as Banner } from '@toastmaster-timer/ui';
import { loadPromptState, subscribeToPromptState } from '@toastmaster-timer/shared';
import { useNewLookChoice } from '../hooks/useNewLook';
import { trackEvent } from '../utils/posthog';

/** Device-local: this note was closed, or its tour taken. */
export const GUIDE_WELCOME_CLOSED_KEY = 'toastmaster_guide_welcome_closed';

function readClosed() {
  try {
    return localStorage.getItem(GUIDE_WELCOME_CLOSED_KEY) === '1';
  } catch {
    return false;
  }
}

function writeClosed() {
  try {
    localStorage.setItem(GUIDE_WELCOME_CLOSED_KEY, '1');
  } catch {
    // Storage refused: closed until the app reopens.
  }
}

const isNewHere = (state) => state.speechesFinished === 0;

/**
 * Today's panel, for someone new: one line offering the guided tour, until
 * they take it, close it, or finish their first speech. New means this device
 * has never finished a speech. While `new_look` is on, the old-look banner
 * (OldLookBanner.jsx) takes this one's place, with the tour and "Try the new
 * look". Design B offers the same tour from its new-look banner; both looks
 * keep it in their menu for later.
 *
 * PostHog: `guide_welcome_shown`, `guide_welcome_dismissed`; taking the tour
 * is the tour's own `guide_opened` with `source: 'welcome'`.
 *
 * @param {{onStartTour: () => void, hidden?: boolean}} props - `hidden` once
 *   the tour started by itself (hooks/useGuideAutoStart.js)
 */
export default function GuideWelcome({ onStartTour, hidden = false }) {
  const [closed, setClosed] = useState(readClosed);
  const [newHere, setNewHere] = useState(() => isNewHere(loadPromptState()));
  // Someone who reverted from the new look is not new, and has a note of their own.
  const optedOut = useNewLookChoice() === 'old';
  const shown = !hidden && !closed && newHere && !optedOut;
  const countedRef = useRef(false);

  useEffect(() => subscribeToPromptState((state) => setNewHere(isNewHere(state))), []);

  useEffect(() => {
    if (!shown || countedRef.current) return;
    countedRef.current = true;
    trackEvent('guide_welcome_shown', { surface: 'zoom' });
  }, [shown]);

  if (!shown) return null;

  const handleTour = () => {
    writeClosed();
    setClosed(true);
    onStartTour();
  };

  const handleDismiss = () => {
    writeClosed();
    trackEvent('guide_welcome_dismissed', { surface: 'zoom' });
    setClosed(true);
  };

  return (
    <Banner
      id="guide-welcome"
      lead="New here?"
      text="A one-minute tour shows you around."
      linkLabel="Take the tour"
      onLink={handleTour}
      onDismiss={handleDismiss}
    />
  );
}
