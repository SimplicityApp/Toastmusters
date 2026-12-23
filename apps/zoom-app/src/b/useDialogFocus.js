import { useEffect, useRef } from 'react';

// Not file inputs: every one in this app is hidden behind a button that opens
// it, so it can never hold focus. Counted as the sheet's last control, it let
// Tab walk out of the sheet and Shift+Tab from Close go nowhere.
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="file"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The keyboard of a modal dialog: focus moves in when it opens and goes back to
 * whatever opened it when it closes, Tab stays inside, and Escape closes it.
 *
 * @param {import('react').RefObject<HTMLElement>} ref - the dialog, with tabIndex={-1}
 * @param {{open: boolean, onClose: () => void}} options
 */
export function useDialogFocus(ref, { open, onClose }) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement;
    const dialog = ref.current;
    const first = dialog?.querySelector(FOCUSABLE);
    (first || dialog)?.focus();

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !dialog) return;
      const focusable = [...dialog.querySelectorAll(FOCUSABLE)];
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const firstEl = focusable[0];
      const lastEl = focusable[focusable.length - 1];
      // Focus is outside when the control that had it was disabled or removed.
      const outside = !dialog.contains(document.activeElement);
      if (event.shiftKey && (outside || document.activeElement === firstEl)) {
        event.preventDefault();
        lastEl.focus();
      } else if (!event.shiftKey && (outside || document.activeElement === lastEl)) {
        event.preventDefault();
        firstEl.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
    };
  }, [open, ref]);
}
