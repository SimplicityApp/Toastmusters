import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { copyText } from '../copyText.js';

/**
 * Copying from a click, Zoom's webview included.
 *
 * jsdom has no `document.execCommand`, so each test installs one that records
 * what was selected when "copy" ran: that is what a real browser would have
 * put on the clipboard.
 */

/** A stand-in for the "copy" command that reports whether it copied. */
function installCommand(result = true) {
  const seen = [];
  document.execCommand = vi.fn((name) => {
    const el = document.activeElement;
    seen.push({ name, text: el?.value?.slice(el.selectionStart, el.selectionEnd) ?? null });
    if (result instanceof Error) throw result;
    return result;
  });
  return seen;
}

describe('copyText', () => {
  let button;

  beforeEach(() => {
    document.body.innerHTML = '<p id="para">Some page text</p><button id="copy">Copy</button>';
    button = document.getElementById('copy');
    button.focus();
  });

  afterEach(() => {
    delete document.execCommand;
    document.body.innerHTML = '';
  });

  it('copies with the copy command, the one Ctrl+C runs, and leaves navigator.clipboard alone', async () => {
    const seen = installCommand(true);
    const clipboard = { writeText: vi.fn() };

    await expect(copyText('Name\tRole\nAda\tSpeaker', { clipboard })).resolves.toBe(true);

    expect(seen).toEqual([{ name: 'copy', text: 'Name\tRole\nAda\tSpeaker' }]);
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });

  it('runs the command before its first await, while the click still counts', () => {
    const seen = installCommand(true);

    const pending = copyText('now', { clipboard: { writeText: vi.fn() } });

    expect(seen).toHaveLength(1);
    return pending;
  });

  it('leaves no textarea behind and puts focus and the selection back', async () => {
    installCommand(true);
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('para'));
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(range);

    await copyText('report');

    expect(document.querySelectorAll('textarea')).toHaveLength(0);
    expect(document.activeElement).toBe(button);
    expect(document.getSelection().toString()).toBe('Some page text');
  });

  it('falls back to navigator.clipboard when the command does not copy', async () => {
    installCommand(false);
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };

    await expect(copyText('link', { clipboard })).resolves.toBe(true);
    expect(clipboard.writeText).toHaveBeenCalledWith('link');
  });

  it('falls back to navigator.clipboard when the command throws', async () => {
    installCommand(new Error('not supported'));
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };

    await expect(copyText('link', { clipboard })).resolves.toBe(true);
    expect(clipboard.writeText).toHaveBeenCalledWith('link');
  });

  it('uses navigator.clipboard where the page has no copy command', async () => {
    const clipboard = { writeText: vi.fn().mockResolvedValue(undefined) };

    await expect(copyText('link', { clipboard })).resolves.toBe(true);
    expect(clipboard.writeText).toHaveBeenCalledWith('link');
  });

  it('resolves false, never rejects, when both are refused', async () => {
    installCommand(false);
    const clipboard = { writeText: vi.fn().mockRejectedValue(new DOMException('denied', 'NotAllowedError')) };

    await expect(copyText('report', { clipboard })).resolves.toBe(false);
  });

  it('resolves false where the page has neither (jsdom: no command, no navigator.clipboard)', async () => {
    expect(navigator.clipboard).toBeUndefined();

    await expect(copyText('report')).resolves.toBe(false);
  });

  it('copies an empty string for null or undefined, not the word', async () => {
    const seen = installCommand(true);

    await copyText(undefined);

    expect(seen[0].text).toBe('');
  });
});
