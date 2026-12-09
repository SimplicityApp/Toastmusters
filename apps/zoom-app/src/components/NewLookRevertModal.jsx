import { useState } from 'react';
import { Send, X } from 'lucide-react';
import { NEW_LOOK_REVERT_SURVEY_ID, NEW_LOOK_REVERT_SURVEY_QUESTION } from '@toastmaster-timer/shared';
import { trackEvent } from '../utils/posthog';
import { surveySentProperties } from '../utils/surveys';

/**
 * "What made you switch back?": one line, asked once, on today's panel, after
 * a device goes back from the new look for the second time (the first is often
 * just a look around). Shown by PeriodicPrompts (NEW_LOOK_REVERT_PROMPT).
 *
 * PostHog: `survey sent` under NEW_LOOK_REVERT_SURVEY_ID (the answer under its
 * question's id), shown on the survey's Results tab; also
 * `new_look_revert_reason_sent` with the answer, for insights; `survey
 * dismissed` for Not now.
 *
 * @param {{ isOpen: boolean, onAnswered: () => void, onDismiss: () => void }} props
 */
export default function NewLookRevertModal({ isOpen, onAnswered, onDismiss }) {
  const [reason, setReason] = useState('');
  const [sent, setSent] = useState(false);

  const handleSend = () => {
    const text = reason.trim();
    if (sent || !text) return;
    if (NEW_LOOK_REVERT_SURVEY_ID) {
      trackEvent(
        'survey sent',
        surveySentProperties(NEW_LOOK_REVERT_SURVEY_ID, [
          { id: NEW_LOOK_REVERT_SURVEY_QUESTION, question: 'What made you switch back?', response: text },
        ])
      );
    }
    trackEvent('new_look_revert_reason_sent', { reason: text });
    setSent(true);
    setTimeout(onAnswered, 1500);
  };

  const handleDismiss = () => {
    if (sent) return;
    if (NEW_LOOK_REVERT_SURVEY_ID) trackEvent('survey dismissed', { $survey_id: NEW_LOOK_REVERT_SURVEY_ID });
    onDismiss();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-look-revert-title"
        data-testid="new-look-revert"
        className="w-full max-w-md rounded-lg bg-white p-6"
      >
        <div className="mb-3 flex items-start justify-between">
          <h3 id="new-look-revert-title" className="text-lg font-semibold">
            What made you switch back?
          </h3>
          <button onClick={handleDismiss} className="flex-shrink-0 text-gray-400 hover:text-gray-600" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>

        {sent ? (
          <p className="py-4 text-center font-medium text-green-600" role="status">
            Thank you, that helps a lot!
          </p>
        ) : (
          <>
            <p className="mb-3 text-sm text-gray-600">
              You went back to the old look again. One line on why helps us fix the new one before it becomes
              everyone&apos;s panel. We ask once.
            </p>
            <label htmlFor="new-look-revert-reason" className="sr-only">
              What made you switch back?
            </label>
            <input
              id="new-look-revert-reason"
              type="text"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && handleSend()}
              placeholder="e.g. I couldn't find the display modes"
              maxLength={500}
              autoFocus
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={handleDismiss}
                className="rounded-lg bg-gray-300 px-4 py-2 text-sm font-semibold text-gray-800 transition-colors hover:bg-gray-400"
              >
                Not now
              </button>
              <button
                onClick={handleSend}
                disabled={!reason.trim()}
                className="flex items-center gap-2 rounded-lg bg-blue-500 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                Send
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
