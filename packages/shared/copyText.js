/**
 * Put text on the clipboard from a click, inside Zoom's webview too.
 *
 * Zoom refuses its apps `navigator.clipboard` (desktop 7.2.5 on macOS rejects
 * `writeText`), yet Ctrl+C / ⌘C on selected text works there. That shortcut
 * runs the webview's own "copy" editing command, which needs no clipboard
 * permission, and `document.execCommand('copy')` runs the same command from a
 * page. WebKit and Chromium both allow it while a click is being handled.
 *
 * So the command goes first, and synchronously: after an awaited refusal from
 * `navigator.clipboard` the click may no longer count as a click, and the
 * command would be refused too. `navigator.clipboard` is the second try, for a
 * browser that has dropped the command.
 *
 * Call it straight from the click handler, before any `await`.
 *
 * @param {string} text
 * @param {{documentImpl?: Document, clipboard?: Clipboard}} [options] - stand-ins for tests
 * @returns {Promise<boolean>} true once the text is on the clipboard; never rejects
 */
export async function copyText(text, { documentImpl, clipboard } = {}) {
  const value = String(text ?? '');
  const doc = documentImpl ?? (typeof document !== 'undefined' ? document : null);
  if (copyWithCommand(value, doc)) return true;

  const board = clipboard ?? (typeof navigator !== 'undefined' ? navigator.clipboard : null);
  if (board?.writeText) {
    try {
      await board.writeText(value);
      return true;
    } catch {
      // Refused (Zoom), or no permission. The caller shows the text instead.
    }
  }
  return false;
}

/**
 * Select the text in a throwaway textarea and run the "copy" command on it,
 * then put focus and the page's selection back where they were.
 *
 * @param {string} value
 * @param {Document|null} doc
 * @returns {boolean} whether the command copied
 */
function copyWithCommand(value, doc) {
  if (!doc?.body || typeof doc.execCommand !== 'function') return false;

  const active = doc.activeElement;
  const selection = doc.getSelection?.() ?? null;
  const ranges = [];
  for (let i = 0; i < (selection?.rangeCount ?? 0); i += 1) ranges.push(selection.getRangeAt(i));

  const area = doc.createElement('textarea');
  area.value = value;
  // Read-only keeps a phone's keyboard down. Still selectable: display:none or
  // visibility:hidden would leave nothing for the command to copy.
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.tabIndex = -1;
  Object.assign(area.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    width: '1px',
    height: '1px',
    padding: '0',
    border: '0',
    opacity: '0',
    pointerEvents: 'none',
    // Under 16px, iOS zooms the page in when the field takes focus.
    fontSize: '16px',
  });
  doc.body.appendChild(area);

  let copied = false;
  try {
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange(0, value.length);
    copied = doc.execCommand('copy') === true;
  } catch {
    copied = false;
  } finally {
    area.remove();
    if (active && active !== doc.body && typeof active.focus === 'function') active.focus({ preventScroll: true });
    if (selection && ranges.length > 0) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
  }
  return copied;
}
