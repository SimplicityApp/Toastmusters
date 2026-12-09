import { useState } from 'react';
import { Send } from 'lucide-react';
import { NEW_LOOK_SURVEY_ID, NEW_LOOK_SURVEY_QUESTIONS } from '@toastmaster-timer/shared';
import { trackEvent } from '../utils/posthog';
import { surveySentProperties } from '../utils/surveys';
import Sheet from '../b/Sheet';

const RATINGS = [1, 2, 3, 4, 5];

/**
 * "How do you like the new look?": a 1 to 5 rating and an optional "What would
 * you change?". Shown once per device by PeriodicPrompts, on design B only,
 * after the new look has been used on two days with three speeches finished
 * in it (promptScheduler's NEW_LOOK_PROMPT). Design B's own sheet: the prompt
 * never shows on today's panel.
 *
 * PostHog: `survey sent` under NEW_LOOK_SURVEY_ID (the rating and the comment,
 * each under its question's id), shown on the survey's Results tab; also
 * `new_look_feedback_sent` with the rating, for insights; `survey dismissed`
 * for Not now.
 *
 * @param {{ isOpen: boolean, onAnswered: () => void, onDismiss: () => void }} props
 */
export default function NewLookFeedbackModal({ isOpen, onAnswered, onDismiss }) {
  const [rating, setRating] = useState(null);
  const [comment, setComment] = useState('');
  const [sent, setSent] = useState(false);

  const handleSend = () => {
    if (sent || !rating) return;
    const text = comment.trim();
    if (NEW_LOOK_SURVEY_ID) {
      trackEvent(
        'survey sent',
        surveySentProperties(NEW_LOOK_SURVEY_ID, [
          { id: NEW_LOOK_SURVEY_QUESTIONS.rating, question: 'How do you like the new look?', response: String(rating) },
          { id: NEW_LOOK_SURVEY_QUESTIONS.change, question: 'What would you change?', response: text },
        ])
      );
    }
    trackEvent('new_look_feedback_sent', { rating, has_comment: Boolean(text), comment: text || undefined });
    setSent(true);
    setTimeout(onAnswered, 1500);
  };

  const handleDismiss = () => {
    if (sent) return;
    if (NEW_LOOK_SURVEY_ID) trackEvent('survey dismissed', { $survey_id: NEW_LOOK_SURVEY_ID });
    onDismiss();
  };

  if (!isOpen) return null;

  return (
    <Sheet open onClose={handleDismiss} title="How do you like the new look?">
      {sent ? (
        <p className="py-4 text-center font-medium text-green-700" role="status">
          Thank you, that helps a lot!
        </p>
      ) : (
        <div data-testid="new-look-feedback">
          <p className="text-sm text-slate-600">
            You have run a few speeches on the new look. One rating, and a line if you like: we ask once.
          </p>

          <div role="radiogroup" aria-label="Your rating, 1 to 5" className="mt-3 flex gap-1.5">
            {RATINGS.map((value) => {
              const chosen = rating === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={chosen}
                  aria-label={`${value} of 5`}
                  onClick={() => setRating(value)}
                  className={`h-10 flex-1 rounded-lg border text-sm font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 ${
                    chosen ? 'border-blue-600 bg-blue-600 text-white' : 'border-gray-300 text-gray-800 hover:bg-slate-50'
                  }`}
                >
                  {value}
                </button>
              );
            })}
          </div>
          <div className="mt-1 flex justify-between text-xs text-slate-500" aria-hidden="true">
            <span>Not for me</span>
            <span>Love it</span>
          </div>

          <label htmlFor="new-look-change" className="mt-4 block text-sm font-medium text-gray-800">
            What would you change? <span className="font-normal text-slate-500">(optional)</span>
          </label>
          <textarea
            id="new-look-change"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            rows={3}
            maxLength={1000}
            className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />

          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={handleDismiss}
              className="rounded-lg px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100"
            >
              Not now
            </button>
            <button
              type="button"
              onClick={handleSend}
              disabled={!rating}
              className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              Send
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
