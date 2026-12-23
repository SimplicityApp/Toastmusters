import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { EMAIL_UPDATES_SENDER, EMAIL_UPDATES_WORDING, EMAIL_UPDATES_WORDINGS } from '@toastmaster-timer/shared';
import { getEmailUpdates, saveEmailUpdates } from '../utils/emailUpdates';
import { useToast } from '../context/ToastContext';
import { useLook } from '../b/LookContext';
import Sheet from '../b/Sheet';
import { useDialogFocus } from '../b/useDialogFocus';

const WORDS = EMAIL_UPDATES_WORDINGS[EMAIL_UPDATES_WORDING];
const FAILED_AFTER_CLOSE = "Your answer about email updates didn't save. You can change it under Feedback, Email updates.";
const BUTTON = 'px-4 py-2 font-semibold rounded-lg transition-colors text-sm disabled:opacity-60';
const PLAIN = `${BUTTON} bg-gray-200 hover:bg-gray-300 text-gray-800`;
const MAIN = `${BUTTON} bg-blue-600 hover:bg-blue-700 text-white`;

/**
 * "Email me about new features?", and the way to change that answer later.
 *
 * Two doors: PeriodicPrompts asks it now and then ("prompt"), and the footer's
 * Feedback menu opens it any time ("menu"). To someone whose emails are on it
 * offers to stop them instead. Nothing is chosen for the user: the emails start
 * only when they press Yes, and closing it answers nothing.
 *
 * The question's words are stored with a yes, so they live in
 * packages/shared/emailUpdates.js, not here.
 *
 * @param {{source: 'prompt'|'menu', onAnswered: (on: boolean) => void, onDismiss: () => void}} props
 */
export default function EmailUpdatesModal({ source, onAnswered, onDismiss }) {
  // As it was when the dialog opened: saving an answer must not turn the
  // question into the other screen under the user's hand.
  const [opened] = useState(getEmailUpdates);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [answer, setAnswer] = useState(null);
  const look = useLook();
  const { showToast } = useToast();

  // The thank-you closes itself; closing it by hand first cancels that.
  const onAnsweredRef = useRef(onAnswered);
  onAnsweredRef.current = onAnswered;
  useEffect(() => {
    if (answer === null) return undefined;
    const timer = setTimeout(() => onAnsweredRef.current(answer), 1500);
    return () => clearTimeout(timer);
  }, [answer]);

  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const save = async (on) => {
    setSaving(true);
    setFailed(false);
    const saved = await saveEmailUpdates(on, source);
    if (!mountedRef.current) {
      // Closed before we knew. Nobody may go on believing the emails stopped.
      if (!saved) showToast(FAILED_AFTER_CLOSE, 'error', 6000);
      return;
    }
    setSaving(false);
    if (!saved) {
      setFailed(true);
      return;
    }
    setAnswer(on);
  };

  // Works while a save is on its way too: a slow connection must not keep this
  // over the timer. The answer still counts, and a failure shows as a toast.
  const close = () => {
    if (answer === null) onDismiss();
    else onAnswered(answer);
  };

  const isOn = opened?.status === 'on';
  // Someone who turned them off and opened this themselves has already said
  // no, so the button that changes nothing just closes.
  const refuse = opened?.status === 'off' ? close : () => save(false);

  const title = isOn ? 'Email updates are on' : WORDS.title;
  const body = (
    <>
      {answer !== null ? (
        <p className="py-4 text-center font-medium text-green-700" role="status">
          {answer ? "Thank you! We'll be in touch when there's something new." : "OK, we won't email you about the app."}
        </p>
      ) : (
        <>
          <p className="mb-3 text-sm text-gray-700">
            {isOn ? "You said yes to emails about the app. They go to the email address on your Zoom account." : WORDS.body}
          </p>
          {!isOn && (
            <p className="mb-4 text-xs text-gray-600">
              {WORDS.withdraw} From {EMAIL_UPDATES_SENDER.name}, {opened?.postalAddress}, {EMAIL_UPDATES_SENDER.contactEmail}.
            </p>
          )}
          {failed && (
            <p className="mb-3 text-sm text-red-700" role="alert">
              That didn&apos;t save. Check your connection and try again.
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {isOn ? (
              <>
                <button type="button" className={PLAIN} disabled={saving} onClick={() => save(false)}>
                  Stop the emails
                </button>
                <button type="button" className={MAIN} disabled={saving} onClick={close}>
                  Keep them
                </button>
              </>
            ) : (
              <>
                <button type="button" className={PLAIN} disabled={saving} onClick={refuse}>
                  {WORDS.no}
                </button>
                <button type="button" className={MAIN} disabled={saving} onClick={() => save(true)}>
                  {WORDS.yes}
                </button>
              </>
            )}
          </div>
        </>
      )}
    </>
  );

  // Design B (plan 13): the same question as a sheet from the bottom edge.
  if (look === 'b') {
    return (
      <Sheet open onClose={close} title={title}>
        {body}
      </Sheet>
    );
  }
  return (
    <ClassicDialog title={title} onClose={close}>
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
