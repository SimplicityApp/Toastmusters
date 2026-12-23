import { useRef } from 'react';
import { X } from 'lucide-react';
import { EMAIL_UPDATES_SENDER, EMAIL_UPDATES_WORDING, EMAIL_UPDATES_WORDINGS } from '@toastmaster-timer/shared';
import { useLook } from '../b/LookContext';
import Sheet from '../b/Sheet';
import { useDialogFocus } from '../b/useDialogFocus';

const WORDS = EMAIL_UPDATES_WORDINGS[EMAIL_UPDATES_WORDING];
const BUTTON = 'px-4 py-2 font-semibold rounded-lg transition-colors text-sm disabled:opacity-60';
const PLAIN = `${BUTTON} bg-gray-200 hover:bg-gray-300 text-gray-800`;
const MAIN = `${BUTTON} bg-blue-600 hover:bg-blue-700 text-white`;

/**
 * "Learn more" beside the email switch: what the emails are for, who sends them
 * and how to stop, with the same choice as the switch. Closing it, whichever
 * way, changes nothing.
 *
 * The words are stored with a yes, so they live in
 * packages/shared/emailUpdates.js, not here.
 *
 * @param {{
 *   on: boolean,
 *   saving: boolean,
 *   postalAddress: string|null,
 *   onAnswer: (on: boolean) => void,
 *   onClose: () => void,
 * }} props
 */
export default function EmailUpdatesModal({ on, saving, postalAddress, onAnswer, onClose }) {
  const look = useLook();
  const title = on ? 'Emails about new features are on' : WORDS.title;
  const from = [EMAIL_UPDATES_SENDER.name, postalAddress, EMAIL_UPDATES_SENDER.contactEmail].filter(Boolean).join(', ');

  const body = (
    <>
      <p className="mb-3 text-sm text-gray-700">{WORDS.body}</p>
      <p className="mb-4 text-xs text-gray-600">
        {WORDS.withdraw} From {from}.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        {on && (
          <button type="button" className={PLAIN} disabled={saving} onClick={() => onAnswer(false)}>
            Stop the emails
          </button>
        )}
        <button type="button" className={on ? MAIN : PLAIN} onClick={onClose}>
          {on ? 'Keep them' : WORDS.no}
        </button>
        {!on && (
          <button type="button" className={MAIN} disabled={saving} onClick={() => onAnswer(true)}>
            {WORDS.yes}
          </button>
        )}
      </div>
    </>
  );

  // Design B (plan 13): the same words as a sheet from the bottom edge.
  if (look === 'b') {
    return (
      <Sheet open onClose={onClose} title={title}>
        {body}
      </Sheet>
    );
  }
  return (
    <ClassicDialog title={title} onClose={onClose}>
      {body}
    </ClassicDialog>
  );
}

function ClassicDialog({ title, onClose, children }) {
  const ref = useRef(null);
  useDialogFocus(ref, { open: true, onClose });
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50 p-4">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="email-updates-title"
        tabIndex={-1}
        className="w-full max-w-md rounded-lg bg-white p-6 outline-none"
      >
        <div className="mb-3 flex items-start justify-between gap-2">
          <h3 id="email-updates-title" className="text-lg font-semibold">
            {title}
          </h3>
          <button type="button" onClick={onClose} className="flex-shrink-0 text-gray-400 hover:text-gray-600" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
