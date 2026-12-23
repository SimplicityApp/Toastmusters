import { useEffect, useRef, useState, lazy, Suspense } from 'react';
import {
  CLUB_PROMPT,
  EMAIL_PROMPT,
  NEW_LOOK_PROMPT,
  NEW_LOOK_REVERT_PROMPT,
  PRO_LAUNCH_PROMPT,
  REVIEW_PROMPT,
  loadPromptState,
  markPromptAnswered,
  markPromptDeclined,
  markPromptShown,
  selectDuePrompt,
  subscribeToForcedPrompt,
  subscribeToPromptState,
} from '@toastmaster-timer/shared';
import { useTimerTick } from '../context/TimerContext';
import { useEmailUpdates } from '../hooks/useEmailUpdates';
import { useEntitlement } from '../hooks/useEntitlement';
import { useFlag } from '../hooks/useFlag';
import { useNewLookChoice } from '../hooks/useNewLook';
import { useLook } from '../b/LookContext';
import { trackEvent } from '../utils/posthog';

const ClubSurveyModal = lazy(() => import('./ClubSurveyModal'));
const EmailUpdatesModal = lazy(() => import('./EmailUpdatesModal'));
const ReviewPromptModal = lazy(() => import('./ReviewPromptModal'));
const ProLaunchModal = lazy(() => import('./ProLaunchModal'));
const NewLookFeedbackModal = lazy(() => import('./NewLookFeedbackModal'));
const NewLookRevertModal = lazy(() => import('./NewLookRevertModal'));

// Prompts this app always asks. The review ask belongs here, where the user
// installed the Zoom app in the first place.
const BASE_PROMPTS = [CLUB_PROMPT, REVIEW_PROMPT];
// Plus the Pro announcement, once Pro is released and only to devices that are
// not Pro already: nobody is told about something they have. Plus, on design B,
// "How do you like the new look?"; and on today's panel, for a device that
// went back to it, "What made you switch back?". Plus the email question, while
// the Worker says this account has an address and has not answered yet.

// Breathing room after "Finish" before a modal appears: the user has just
// stopped a speech and may be lining up the next speaker. If they start the
// next one within the delay the prompt stays queued and waits for the next gap.
const SHOW_DELAY_MS = 2500;

/**
 * Shows an occasional prompt (club question, email updates, Zoom review, the
 * one-time Pro announcement, the new look's two questions) once the user has timed enough
 * speeches. Cadence and history
 * live in the shared prompt scheduler; this component only decides which
 * prompts apply and when it is polite to interrupt.
 */
export default function PeriodicPrompts() {
  const { isRunning } = useTimerTick();
  const { isPro, known: planKnown } = useEntitlement();
  const { enabled: proReleased, known: flagsKnown } = useFlag('pro');
  const look = useLook();
  const lookChoice = useNewLookChoice();
  const emailUpdates = useEmailUpdates();
  // Queued: due, but waiting for a safe moment. Visible: actually on screen.
  const [queued, setQueued] = useState(null);
  const [visible, setVisible] = useState(null);

  // Both answers must be in: a Pro device whose plan has not loaded yet looks
  // free for a moment, and must not be told about Pro in that moment.
  const proLaunchEligible = flagsKnown && proReleased && planKnown && !isPro;
  // A ref, so the store subscription and the delayed re-check below read the
  // current gate rather than the one they were created with.
  const enabledRef = useRef(BASE_PROMPTS);
  const enabled = [...BASE_PROMPTS];
  if (proLaunchEligible) enabled.push(PRO_LAUNCH_PROMPT);
  if (emailUpdates?.status === 'ask') enabled.push(EMAIL_PROMPT);
  if (look === 'b') enabled.push(NEW_LOOK_PROMPT);
  else if (lookChoice === 'old') enabled.push(NEW_LOOK_REVERT_PROMPT);
  enabledRef.current = enabled;

  // "What made you switch back?" answers the switch that just put today's
  // panel on screen, so it is looked for when the panel mounts, not only after
  // a Finish. It still waits for the timer to stop and SHOW_DELAY_MS.
  useEffect(() => {
    if (!enabledRef.current.includes(NEW_LOOK_REVERT_PROMPT)) return;
    const due = selectDuePrompt(loadPromptState(), Date.now(), [NEW_LOOK_REVERT_PROMPT]);
    if (due) setQueued((current) => current ?? due);
  }, []);

  useEffect(
    () =>
      subscribeToPromptState((state) => {
        setQueued((current) => current ?? selectDuePrompt(state, Date.now(), enabledRef.current));
      }),
    []
  );

  // Debug panel only: straight to the screen, no cadence and no delay.
  useEffect(
    () =>
      subscribeToForcedPrompt((prompt) => {
        setQueued(null);
        setVisible(prompt);
      }),
    []
  );

  useEffect(() => {
    if (!queued || visible || isRunning) return;

    const timer = setTimeout(() => {
      // Re-check against stored state: another tab or window may have asked
      // since this prompt was queued.
      const due = selectDuePrompt(loadPromptState(), Date.now(), enabledRef.current);
      if (!due) {
        setQueued(null);
        return;
      }
      markPromptShown(due);
      trackEvent('periodic_prompt_shown', { prompt: due });
      setVisible(due);
    }, SHOW_DELAY_MS);

    return () => clearTimeout(timer);
  }, [queued, visible, isRunning]);

  const close = () => {
    setVisible(null);
    setQueued(null);
  };

  // Answered and declined are both terminal in the scheduler; a plain dismissal
  // just counts as one ask and leaves the prompt eligible later.
  const handleAnswered = (prompt) => {
    markPromptAnswered(prompt);
    trackEvent('periodic_prompt_answered', { prompt });
    close();
  };

  const handleDismiss = (prompt) => {
    trackEvent('periodic_prompt_dismissed', { prompt });
    close();
  };

  const handleDecline = (prompt) => {
    markPromptDeclined(prompt);
    trackEvent('periodic_prompt_declined', { prompt });
    close();
  };

  if (!visible) return null;

  return (
    <Suspense fallback={null}>
      {visible === CLUB_PROMPT && (
        <ClubSurveyModal
          isOpen
          onAnswered={() => handleAnswered(CLUB_PROMPT)}
          onDismiss={() => handleDismiss(CLUB_PROMPT)}
          onDecline={() => handleDecline(CLUB_PROMPT)}
        />
      )}
      {visible === EMAIL_PROMPT && (
        <EmailUpdatesModal
          source="prompt"
          onAnswered={(on) => (on ? handleAnswered(EMAIL_PROMPT) : handleDecline(EMAIL_PROMPT))}
          onDismiss={() => handleDismiss(EMAIL_PROMPT)}
        />
      )}
      {visible === REVIEW_PROMPT && (
        <ReviewPromptModal
          isOpen
          onAnswered={() => handleAnswered(REVIEW_PROMPT)}
          onDismiss={() => handleDismiss(REVIEW_PROMPT)}
          onDecline={() => handleDecline(REVIEW_PROMPT)}
        />
      )}
      {visible === NEW_LOOK_PROMPT && (
        <NewLookFeedbackModal
          isOpen
          onAnswered={() => handleAnswered(NEW_LOOK_PROMPT)}
          onDismiss={() => handleDismiss(NEW_LOOK_PROMPT)}
        />
      )}
      {visible === NEW_LOOK_REVERT_PROMPT && (
        <NewLookRevertModal
          isOpen
          onAnswered={() => handleAnswered(NEW_LOOK_REVERT_PROMPT)}
          onDismiss={() => handleDismiss(NEW_LOOK_REVERT_PROMPT)}
        />
      )}
      {visible === PRO_LAUNCH_PROMPT && (
        <ProLaunchModal
          isOpen
          onAnswered={() => handleAnswered(PRO_LAUNCH_PROMPT)}
          onDismiss={() => handleDismiss(PRO_LAUNCH_PROMPT)}
        />
      )}
    </Suspense>
  );
}
