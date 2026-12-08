import { useState } from 'react';
import { AnnouncementBanner as Banner } from '@toastmaster-timer/ui';
import { useFlag } from '../hooks/useFlag';
import { NEW_LOOK_FOR_EVERYONE_ON, setNewLookChoice, useNewLookChoice } from '../hooks/useNewLook';
import { setUserProperties, trackEvent } from '../utils/posthog';

/** Device-local: the × on this note was pressed. */
export const OLD_LOOK_NOTE_CLOSED_KEY = 'toastmaster_old_look_note_closed';

function readClosed() {
  try {
    return localStorage.getItem(OLD_LOOK_NOTE_CLOSED_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * The way back after "Revert to old look" (b/NewLookBanner.jsx) or ⋯ → Back to
 * the old look: on today's panel, while `new_look` is on and this device chose
 * the old look, one line offers the new look again, and says the old look
 * lasts until NEW_LOOK_FOR_EVERYONE_ON. Nothing for anyone else.
 *
 * PostHog: `new_look_restored` (and the person property `new_look_reverted`
 * back to false), `old_look_note_dismissed`.
 */
export default function OldLookNote() {
  const { enabled, known } = useFlag('new_look');
  const choice = useNewLookChoice();
  const [closed, setClosed] = useState(readClosed);

  if (!known || !enabled || choice !== 'old' || closed) return null;

  const handleRestore = () => {
    trackEvent('new_look_restored', { surface: 'zoom', source: 'old_look_note' });
    setUserProperties({ new_look_reverted: false });
    setNewLookChoice('new');
  };

  const handleDismiss = () => {
    try {
      localStorage.setItem(OLD_LOOK_NOTE_CLOSED_KEY, '1');
    } catch {
      // Storage refused: closed until the app reopens.
    }
    trackEvent('old_look_note_dismissed', { surface: 'zoom' });
    setClosed(true);
  };

  return (
    <Banner
      id="old-look"
      lead="Old look:"
      text={`you switched back on this device, until ${NEW_LOOK_FOR_EVERYONE_ON}.`}
      linkLabel="Use the new look"
      onLink={handleRestore}
      onDismiss={handleDismiss}
    />
  );
}
