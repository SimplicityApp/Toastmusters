import { useState, useSyncExternalStore } from 'react';
import { useToast } from '../context/ToastContext';
import { getEmailUpdates, saveEmailUpdates, subscribeEmailUpdates } from '../utils/emailUpdates';

const SAVED = {
  yes: "Thank you! We'll email you when there's something new.",
  no: "OK, we won't email you about the app.",
};
// Not "didn't save": the Worker may have it, with only its reply lost.
const FAILED = 'That may not have saved. Check your connection and try again.';

/**
 * The email switch: where this account stands (utils/emailUpdates.js), and the
 * way to change it. Lives in the footer rather than in the menu or the dialog,
 * so an answer that fails to save is told even after either has closed.
 *
 * @returns {{
 *   offered: boolean,
 *   unanswered: boolean,
 *   on: boolean,
 *   saving: boolean,
 *   postalAddress: string|null,
 *   answer: (on: boolean, source: 'switch'|'learn_more') => Promise<void>,
 * }} `on` shows an answer on its way already, and goes back if it fails
 */
export function useEmailUpdates() {
  const state = useSyncExternalStore(subscribeEmailUpdates, getEmailUpdates, getEmailUpdates);
  const { showToast } = useToast();
  const [pending, setPending] = useState(null);

  const answer = async (on, source) => {
    if (pending !== null) return;
    setPending(on);
    const saved = await saveEmailUpdates(on, source);
    setPending(null);
    if (saved) showToast(on ? SAVED.yes : SAVED.no, 'success');
    else showToast(FAILED, 'error', 6000);
  };

  return {
    offered: state !== null,
    unanswered: state?.status === 'ask',
    on: pending ?? (state?.status === 'on'),
    saving: pending !== null,
    postalAddress: state?.postalAddress ?? null,
    answer,
  };
}
